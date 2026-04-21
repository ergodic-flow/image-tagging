import os
import json
import sqlite3
import threading
import mimetypes
from pathlib import Path
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, UploadFile, File, Form, Query
from fastapi.responses import JSONResponse, FileResponse
import uvicorn

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "tagger.db")
THUMB_DIR = os.path.join(DATA_DIR, "thumbnails")

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".tiff", ".tif"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS datasets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    folder_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scanning',
    total_images INTEGER NOT NULL DEFAULT 0,
    scanned_images INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dataset_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    file_path TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    annotations TEXT NOT NULL DEFAULT '[]',
    annotated INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
    UNIQUE(dataset_id, file_path)
);
"""


def get_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    conn.close()


def scan_dataset(dataset_id, folder_path):
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL")

    image_files = []
    for root, _dirs, files in os.walk(folder_path):
        for f in files:
            if Path(f).suffix.lower() in IMAGE_EXTS:
                image_files.append(os.path.join(root, f))

    total = len(image_files)
    conn.execute("UPDATE datasets SET total_images=? WHERE id=?", (total, dataset_id))
    conn.commit()

    batch = []
    batch_size = 500

    for i, fpath in enumerate(image_files):
        fname = os.path.basename(fpath)
        batch.append((dataset_id, fname, fpath))

        if len(batch) >= batch_size:
            conn.executemany(
                "INSERT OR IGNORE INTO images (dataset_id, filename, file_path) VALUES (?, ?, ?)", batch
            )
            conn.execute("UPDATE datasets SET scanned_images=? WHERE id=?", (i + 1, dataset_id))
            conn.commit()
            batch = []

    if batch:
        conn.executemany(
            "INSERT OR IGNORE INTO images (dataset_id, filename, file_path) VALUES (?, ?, ?)", batch
        )
        conn.execute("UPDATE datasets SET scanned_images=? WHERE id=?", (total, dataset_id))
        conn.commit()

    actual_count = conn.execute(
        "SELECT COUNT(*) FROM images WHERE dataset_id=?", (dataset_id,)
    ).fetchone()[0]
    conn.execute(
        "UPDATE datasets SET status='ready', total_images=?, scanned_images=? WHERE id=?",
        (actual_count, actual_count, dataset_id),
    )
    conn.commit()
    conn.close()


def get_dataset_id_for_image(image_id):
    conn = get_db()
    row = conn.execute("SELECT dataset_id FROM images WHERE id=?", (image_id,)).fetchone()
    conn.close()
    return row["dataset_id"] if row else 0


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/api/browse")
def browse_fs(path: str = "~"):
    path = os.path.expanduser(path)
    path = os.path.abspath(path)

    if not os.path.isdir(path):
        return JSONResponse({"error": "not a directory", "current": path, "parent": None, "dirs": []}, status_code=400)

    entries = []
    try:
        for entry in sorted(os.scandir(path), key=lambda e: e.name.lower()):
            if entry.is_dir() and not entry.name.startswith("."):
                entries.append({"name": entry.name, "path": entry.path})
    except PermissionError:
        pass

    home = str(Path.home())
    path_parent = str(Path(path).parent)
    parent = path_parent if path_parent != path else None

    return {"current": path, "parent": parent, "home": home, "dirs": entries}


@app.get("/")
def serve_index():
    return FileResponse(os.path.join(BASE_DIR, "index.html"))


@app.get("/styles.css")
def serve_css():
    return FileResponse(os.path.join(BASE_DIR, "styles.css"), media_type="text/css")


@app.get("/app.js")
def serve_js():
    return FileResponse(os.path.join(BASE_DIR, "app.js"), media_type="application/javascript")


@app.get("/api/datasets")
def list_datasets():
    db = get_db()
    rows = db.execute(
        """SELECT d.*,
                  (SELECT COUNT(*) FROM images WHERE dataset_id=d.id) AS image_count,
                  (SELECT COUNT(*) FROM images WHERE dataset_id=d.id AND annotated=1) AS annotated_count
           FROM datasets d ORDER BY d.created_at DESC"""
    ).fetchall()
    db.close()
    return [dict(r) for r in rows]


@app.post("/api/datasets")
async def create_dataset(request: Request):
    data = await request.json()
    name = data.get("name", "").strip()
    folder_path = data.get("folder_path", "").strip()

    if not name or not folder_path:
        return JSONResponse({"error": "name and folder_path are required"}, status_code=400)

    folder = Path(folder_path)
    if not folder.is_dir():
        return JSONResponse({"error": f"Directory not found: {folder_path}"}, status_code=400)

    db = get_db()
    cur = db.execute(
        "INSERT INTO datasets (name, folder_path) VALUES (?, ?)", (name, str(folder.resolve()))
    )
    db.commit()
    dataset_id = cur.lastrowid

    t = threading.Thread(target=scan_dataset, args=(dataset_id, str(folder.resolve())), daemon=True)
    t.start()

    row = db.execute("SELECT * FROM datasets WHERE id=?", (dataset_id,)).fetchone()
    db.close()
    return JSONResponse(dict(row), status_code=201)


@app.get("/api/datasets/{dataset_id}")
def get_dataset(dataset_id: int):
    db = get_db()
    row = db.execute(
        """SELECT d.*,
                  (SELECT COUNT(*) FROM images WHERE dataset_id=d.id) AS image_count,
                  (SELECT COUNT(*) FROM images WHERE dataset_id=d.id AND annotated=1) AS annotated_count
           FROM datasets d WHERE d.id=?""",
        (dataset_id,),
    ).fetchone()
    db.close()
    if not row:
        return JSONResponse({"error": "not found"}, status_code=404)
    return dict(row)


@app.delete("/api/datasets/{dataset_id}")
def delete_dataset(dataset_id: int):
    db = get_db()
    db.execute("DELETE FROM datasets WHERE id=?", (dataset_id,))
    db.commit()
    db.close()
    thumb_dir = os.path.join(THUMB_DIR, str(dataset_id))
    if os.path.isdir(thumb_dir):
        import shutil
        shutil.rmtree(thumb_dir, ignore_errors=True)
    return {"ok": True}


@app.get("/api/datasets/{dataset_id}/images")
def list_images(dataset_id: int, page: int = 1, per_page: int = 50, filter: str = "all"):
    db = get_db()
    per_page = max(1, min(200, per_page))
    offset = (page - 1) * per_page

    where = "WHERE dataset_id=?"
    params = [dataset_id]

    if filter == "annotated":
        where += " AND annotated=1"
    elif filter == "unannotated":
        where += " AND annotated=0"

    total = db.execute(f"SELECT COUNT(*) FROM images {where}", params).fetchone()[0]
    rows = db.execute(
        f"SELECT id, filename, annotated FROM images {where} ORDER BY filename LIMIT ? OFFSET ?",
        params + [per_page, offset],
    ).fetchall()
    db.close()

    return {
        "images": [dict(r) for r in rows],
        "page": page,
        "per_page": per_page,
        "total": total,
        "total_pages": max(1, -(-total // per_page)),
    }


@app.get("/api/datasets/{dataset_id}/next-unannotated")
def next_unannotated(dataset_id: int, after: int = 0):
    db = get_db()
    row = db.execute(
        "SELECT id, filename FROM images WHERE dataset_id=? AND annotated=0 AND id>? ORDER BY id LIMIT 1",
        (dataset_id, after),
    ).fetchone()
    if row:
        db.close()
        return dict(row)
    row = db.execute(
        "SELECT id, filename FROM images WHERE dataset_id=? AND annotated=0 ORDER BY id LIMIT 1",
        (dataset_id,),
    ).fetchone()
    db.close()
    if row:
        return dict(row)
    return None


@app.get("/api/datasets/{dataset_id}/stats")
def dataset_stats(dataset_id: int):
    db = get_db()
    total = db.execute("SELECT COUNT(*) FROM images WHERE dataset_id=?", (dataset_id,)).fetchone()[0]
    annotated = db.execute(
        "SELECT COUNT(*) FROM images WHERE dataset_id=? AND annotated=1", (dataset_id,)
    ).fetchone()[0]

    label_counts = {}
    rows = db.execute(
        "SELECT annotations FROM images WHERE dataset_id=? AND annotated=1", (dataset_id,)
    ).fetchall()
    db.close()
    for r in rows:
        try:
            anns = json.loads(r["annotations"])
            for ann in anns:
                for label in ann.get("labels", []):
                    label_counts[label] = label_counts.get(label, 0) + 1
        except (json.JSONDecodeError, TypeError):
            pass

    return {"total": total, "annotated": annotated, "unannotated": total - annotated, "labels": label_counts}


@app.get("/api/images/{image_id}")
def get_image_info(image_id: int):
    db = get_db()
    row = db.execute(
        """SELECT i.*, d.folder_path AS dataset_folder
           FROM images i JOIN datasets d ON i.dataset_id=d.id WHERE i.id=?""",
        (image_id,),
    ).fetchone()
    if not row:
        db.close()
        return JSONResponse({"error": "not found"}, status_code=404)

    d = dict(row)
    d["annotations"] = json.loads(d["annotations"])

    if d["width"] is None:
        try:
            from PIL import Image as PILImage

            with PILImage.open(d["file_path"]) as img:
                d["width"], d["height"] = img.size
                db.execute("UPDATE images SET width=?, height=? WHERE id=?", (d["width"], d["height"], image_id))
                db.commit()
        except Exception:
            pass

    db.close()
    del d["dataset_folder"]
    return d


@app.get("/api/images/{image_id}/file")
def serve_image_file(image_id: int, size: str = "full"):
    db = get_db()
    row = db.execute("SELECT file_path FROM images WHERE id=?", (image_id,)).fetchone()
    if not row:
        db.close()
        return JSONResponse({"error": "not found"}, status_code=404)

    file_path = row["file_path"]

    if size == "thumb":
        thumb_dir = os.path.join(THUMB_DIR, str(get_dataset_id_for_image(image_id)))
        thumb_path = os.path.join(thumb_dir, f"{image_id}.jpg")
        if os.path.exists(thumb_path):
            db.close()
            return FileResponse(thumb_path, media_type="image/jpeg")

        try:
            from PIL import Image as PILImage

            img = PILImage.open(file_path)
            img.thumbnail((300, 300))
            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            os.makedirs(thumb_dir, exist_ok=True)
            img.save(thumb_path, "JPEG", quality=75)
            db.close()
            return FileResponse(thumb_path, media_type="image/jpeg")
        except Exception:
            pass

    db.close()
    mime, _ = mimetypes.guess_type(file_path)
    return FileResponse(file_path, media_type=mime or "application/octet-stream")


@app.put("/api/images/{image_id}/annotations")
async def save_annotations(image_id: int, request: Request):
    db = get_db()
    data = await request.json()
    annotations = data.get("annotations", [])

    ann_json = json.dumps(annotations)
    annotated = 1 if annotations else 0
    db.execute(
        "UPDATE images SET annotations=?, annotated=? WHERE id=?", (ann_json, annotated, image_id)
    )
    db.commit()
    db.close()
    return {"ok": True}


@app.get("/api/datasets/{dataset_id}/export-coco")
def export_coco(dataset_id: int):
    db = get_db()
    ds = db.execute("SELECT * FROM datasets WHERE id=?", (dataset_id,)).fetchone()
    if not ds:
        db.close()
        return JSONResponse({"error": "not found"}, status_code=404)

    rows = db.execute(
        "SELECT * FROM images WHERE dataset_id=? AND annotated=1 ORDER BY id", (dataset_id,)
    ).fetchall()

    coco = {"images": [], "annotations": [], "categories": []}
    cat_map = {}
    cat_id = 1
    ann_id = 1
    img_id_seq = 1

    for row in rows:
        img_id = img_id_seq
        img_id_seq += 1

        width = row["width"]
        height = row["height"]
        if width is None or height is None:
            try:
                from PIL import Image as PILImage

                with PILImage.open(row["file_path"]) as img:
                    width, height = img.size
                    db.execute("UPDATE images SET width=?, height=? WHERE id=?", (width, height, row["id"]))
            except Exception:
                width, height = 0, 0

        coco.images.append(
            {"id": img_id, "file_name": row["filename"], "width": width, "height": height}
        )

        anns = json.loads(row["annotations"])
        for ann in anns:
            for label in ann.get("labels", []):
                if label not in cat_map:
                    cat_map[label] = cat_id
                    coco.categories.append({"id": cat_id, "name": label})
                    cat_id += 1

            coco_ann = {
                "id": ann_id,
                "image_id": img_id,
                "category_id": cat_map[ann["labels"][0]] if ann.get("labels") else 0,
                "iscrowd": 0,
            }

            if len(ann.get("labels", [])) > 1:
                coco_ann["category_ids"] = [cat_map[l] for l in ann["labels"] if l in cat_map]
                coco_ann["labels"] = ann["labels"]

            if ann["type"] == "bbox":
                coco_ann["bbox"] = ann["bbox"]
                coco_ann["area"] = ann["bbox"][2] * ann["bbox"][3]
            elif ann["type"] == "polygon" and len(ann.get("points", [])) >= 3:
                pts = ann["points"]
                flat = [c for p in pts for c in p]
                coco_ann["segmentation"] = [flat]
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
                min_x, min_y = min(xs), min(ys)
                coco_ann["bbox"] = [min_x, min_y, max(xs) - min_x, max(ys) - min_y]
                coco_ann["area"] = coco_ann["bbox"][2] * coco_ann["bbox"][3]

            ann_id += 1
            coco.annotations.append(coco_ann)

    db.commit()
    db.close()
    return coco


@app.post("/api/datasets/{dataset_id}/import-coco")
async def import_coco(dataset_id: int, file: UploadFile = File(...), merge: str = Form("replace")):
    db = get_db()
    ds = db.execute("SELECT * FROM datasets WHERE id=?", (dataset_id,)).fetchone()
    if not ds:
        db.close()
        return JSONResponse({"error": "dataset not found"}, status_code=404)

    if not file.filename.lower().endswith(".json"):
        db.close()
        return JSONResponse({"error": "file must be .json"}, status_code=400)

    try:
        content = await file.read()
        coco = json.loads(content)
    except json.JSONDecodeError as e:
        db.close()
        return JSONResponse({"error": f"invalid JSON: {e}"}, status_code=400)

    required = {"images", "annotations", "categories"}
    if not required.issubset(coco.keys()):
        db.close()
        return JSONResponse({"error": f"COCO JSON must contain: {', '.join(required)}"}, status_code=400)

    cat_map = {c["id"]: c["name"] for c in coco["categories"]}

    img_lookup = {}
    for img in coco["images"]:
        fname = img.get("file_name", "")
        img_lookup[img["id"]] = fname

    anns_by_image = {}
    for ann in coco["annotations"]:
        img_id = ann.get("image_id")
        if img_id is None:
            continue
        anns_by_image.setdefault(img_id, []).append(ann)

    image_rows = db.execute(
        "SELECT id, filename, file_path, annotations FROM images WHERE dataset_id=?",
        (dataset_id,),
    ).fetchall()

    filename_to_row = {}
    for row in image_rows:
        filename_to_row[row["filename"]] = row

    next_ann_id = 1
    for row in image_rows:
        try:
            existing = json.loads(row["annotations"])
            for a in existing:
                num = int((a.get("id") or "ann_0").replace("ann_", ""))
                if num >= next_ann_id:
                    next_ann_id = num + 1
        except (json.JSONDecodeError, ValueError):
            pass

    imported_images = 0
    imported_annotations = 0
    skipped_images = 0

    for coco_img_id, fname in img_lookup.items():
        row = filename_to_row.get(fname)
        if row is None:
            skipped_images += 1
            continue

        coco_anns = anns_by_image.get(coco_img_id, [])
        if not coco_anns:
            continue

        new_annotations = []

        if merge == "merge":
            try:
                new_annotations = json.loads(row["annotations"])
            except (json.JSONDecodeError, TypeError):
                new_annotations = []

        for coco_ann in coco_anns:
            labels = []
            cat_id = coco_ann.get("category_id")
            if cat_id is not None and cat_id in cat_map:
                labels.append(cat_map[cat_id])
            extra_ids = coco_ann.get("category_ids", [])
            for cid in extra_ids:
                if cid in cat_map and cat_map[cid] not in labels:
                    labels.append(cat_map[cid])
            extra_lbls = coco_ann.get("labels", [])
            for lbl in extra_lbls:
                if lbl not in labels:
                    labels.append(lbl)

            ann_entry = None
            if "bbox" in coco_ann:
                ann_entry = {
                    "id": f"ann_{next_ann_id}",
                    "type": "bbox",
                    "bbox": coco_ann["bbox"],
                    "labels": labels,
                }
            elif "segmentation" in coco_ann:
                segs = coco_ann["segmentation"]
                if segs and len(segs) > 0 and len(segs[0]) >= 6:
                    flat = segs[0]
                    points = [[flat[i], flat[i + 1]] for i in range(0, len(flat), 2)]
                    ann_entry = {
                        "id": f"ann_{next_ann_id}",
                        "type": "polygon",
                        "points": points,
                        "labels": labels,
                    }

            if ann_entry:
                next_ann_id += 1
                new_annotations.append(ann_entry)
                imported_annotations += 1

        ann_json = json.dumps(new_annotations)
        annotated = 1 if new_annotations else 0
        db.execute(
            "UPDATE images SET annotations=?, annotated=? WHERE id=?",
            (ann_json, annotated, row["id"]),
        )
        imported_images += 1

    db.commit()
    db.close()

    return {
        "imported_images": imported_images,
        "imported_annotations": imported_annotations,
        "skipped_images": skipped_images,
    }


if __name__ == "__main__":
    print("Image Tagger server running at http://localhost:5001")
    uvicorn.run(app, host="127.0.0.1", port=5001)
