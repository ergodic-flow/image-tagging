const COLORS = [
  '#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF',
  '#FF9F40', '#E74C3C', '#2ECC71', '#9B59B6', '#1ABC9C',
  '#F39C12', '#E91E63', '#00BCD4', '#8BC34A', '#FF5722'
];

const CLOSE_THRESHOLD = 10;

let app;

class AnnotationApp {
  constructor() {
    this.datasets = [];
    this.currentDataset = null;

    this.pageImages = [];
    this.currentPage = 1;
    this.totalPages = 1;
    this.totalImages = 0;
    this.filter = 'all';

    this.currentImage = null;
    this.annotations = [];

    this.currentTool = 'select';
    this.selectedAnnotationId = null;

    this.isDrawing = false;
    this.drawStart = null;
    this.drawCurrent = null;
    this.polygonPoints = [];

    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.isPanning = false;
    this.panStart = { x: 0, y: 0, panX: 0, panY: 0 };
    this.dragMode = null;
    this.dragStartImg = null;
    this.dragOriginal = null;
    this.baseScale = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    this.undoStack = [];
    this.knownLabels = new Set();
    this.lastLabels = [];
    this.nextId = 1;
    this.dirty = false;
    this.saveTimeout = null;
    this.saving = false;
    this.scanPollTimer = null;

    this.init();
  }

  init() {
    this.cacheDom();
    this.bindEvents();
    this.resizeCanvas();
    this.render();
    this.loadDatasets();
  }

  cacheDom() {
    this.canvas = document.getElementById('editor-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.imageList = document.getElementById('image-list');
    this.annotationList = document.getElementById('annotation-list');
    this.labelInput = document.getElementById('label-input');
    this.labelEditor = document.getElementById('label-editor');
    this.statusTool = document.getElementById('status-tool');
    this.statusImage = document.getElementById('status-image');
    this.statusAnnotations = document.getElementById('status-annotations');
    this.statusZoom = document.getElementById('status-zoom');
    this.imageCount = document.getElementById('image-count');
    this.quickLabelsList = document.getElementById('quick-labels-list');
    this.qlCount = document.getElementById('ql-count');
    this.canvasWrapper = document.getElementById('canvas-wrapper');
    this.datasetSelect = document.getElementById('dataset-select');
    this.pagination = document.getElementById('pagination');
    this.pageInfo = document.getElementById('page-info');
    this.saveIndicator = document.getElementById('save-indicator');
    this.modalOverlay = document.getElementById('modal-overlay');
    this.scanProgress = document.getElementById('scan-progress');
    this.progressFill = document.getElementById('progress-fill');
    this.progressText = document.getElementById('progress-text');
    this.inputDsName = document.getElementById('input-ds-name');
    this.inputDsPath = document.getElementById('input-ds-path');
    this.folderBrowser = document.getElementById('folder-browser');
    this.browserList = document.getElementById('browser-list');
    this.browserBreadcrumbs = document.getElementById('browser-breadcrumbs');
    this.browserCurrentPath = document.getElementById('browser-current-path');
  }

  bindEvents() {
    document.getElementById('btn-new-dataset').addEventListener('click', () => this.openModal());
    document.getElementById('btn-modal-cancel').addEventListener('click', () => this.closeModal());
    document.getElementById('btn-modal-create').addEventListener('click', () => this.createDataset());
    document.getElementById('btn-browse').addEventListener('click', () => this.openFolderBrowser());
    document.getElementById('btn-browser-up').addEventListener('click', () => { if (this.browserPath) this.browseTo(this.parentOf(this.browserPath)); });
    document.getElementById('btn-browser-home').addEventListener('click', () => { if (this.browserHome) this.browseTo(this.browserHome); });
    document.getElementById('btn-select-folder').addEventListener('click', () => this.selectBrowserFolder());
    this.modalOverlay.addEventListener('click', (e) => {
      if (e.target === this.modalOverlay) this.closeModal();
    });

    this.importModalOverlay = document.getElementById('import-modal-overlay');
    this.importDropZone = document.getElementById('import-drop-zone');
    this.importFileInput = document.getElementById('import-file-input');
    this.importFileInfo = document.getElementById('import-file-info');
    this.importFileName = document.getElementById('import-file-name');
    this.importResult = document.getElementById('import-result');
    this.importBtnGo = document.getElementById('btn-import-go');
    this.importMergeMode = document.getElementById('import-merge-mode');
    this.importFile = null;

    document.getElementById('btn-import-cancel').addEventListener('click', () => this.closeImportModal());
    this.importModalOverlay.addEventListener('click', (e) => {
      if (e.target === this.importModalOverlay) this.closeImportModal();
    });
    this.importDropZone.addEventListener('click', () => this.importFileInput.click());
    this.importFileInput.addEventListener('change', (e) => this.handleImportFile(e.target.files[0]));
    this.importDropZone.addEventListener('dragover', (e) => { e.preventDefault(); this.importDropZone.classList.add('drag-over'); });
    this.importDropZone.addEventListener('dragleave', () => this.importDropZone.classList.remove('drag-over'));
    this.importDropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      this.importDropZone.classList.remove('drag-over');
      if (e.dataTransfer.files.length > 0) this.handleImportFile(e.dataTransfer.files[0]);
    });
    document.getElementById('import-file-clear').addEventListener('click', () => this.clearImportFile());
    this.importBtnGo.addEventListener('click', () => this.doImport());

    this.datasetSelect.addEventListener('change', () => {
      const id = parseInt(this.datasetSelect.value);
      if (id) this.selectDataset(id);
    });

    document.getElementById('btn-save').addEventListener('click', () => this.flushSave());
    document.getElementById('btn-export').addEventListener('click', () => this.exportCOCO());
    document.getElementById('btn-import').addEventListener('click', () => this.openImportModal());
    document.getElementById('btn-undo').addEventListener('click', () => this.undo());
    document.getElementById('btn-next').addEventListener('click', () => this.nextUnannotated());
    document.getElementById('btn-add-label').addEventListener('click', () => this.addLabel());

    this.labelInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.addLabel();
    });

    document.querySelectorAll('.tool-btn').forEach(btn => {
      btn.addEventListener('click', () => this.setTool(btn.dataset.tool));
    });

    document.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.filter = btn.dataset.filter;
        document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.currentPage = 1;
        this.loadPage();
      });
    });

    document.getElementById('btn-prev-page').addEventListener('click', () => {
      if (this.currentPage > 1) { this.currentPage--; this.loadPage(); }
    });
    document.getElementById('btn-next-page').addEventListener('click', () => {
      if (this.currentPage < this.totalPages) { this.currentPage++; this.loadPage(); }
    });

    this.canvas.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.canvas.addEventListener('mousemove', (e) => this.onMouseMove(e));
    this.canvas.addEventListener('mouseup', (e) => this.onMouseUp(e));
    this.canvas.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('resize', () => {
      this.resizeCanvas();
      this.render();
    });

    window.addEventListener('beforeunload', (e) => {
      if (this.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    document.addEventListener('keydown', (e) => this.onKeyDown(e));
  }

  // ------------------------------------------------------------------
  // Dataset management
  // ------------------------------------------------------------------

  async loadDatasets() {
    const resp = await fetch('/api/datasets');
    this.datasets = await resp.json();
    this.renderDatasetSelect();
  }

  renderDatasetSelect() {
    const val = this.datasetSelect.value;
    this.datasetSelect.innerHTML = '<option value="">Select dataset...</option>';
    this.datasets.forEach(ds => {
      const opt = document.createElement('option');
      opt.value = ds.id;
      opt.textContent = `${ds.name} (${ds.annotated_count || 0}/${ds.image_count || 0})`;
      this.datasetSelect.appendChild(opt);
    });
    if (val) this.datasetSelect.value = val;
  }

  openModal() {
    this.inputDsName.value = '';
    this.inputDsPath.value = '';
    this.scanProgress.classList.add('hidden');
    this.folderBrowser.classList.add('hidden');
    this.modalOverlay.classList.remove('hidden');
    this.inputDsName.focus();
  }

  closeModal() {
    this.modalOverlay.classList.add('hidden');
    if (this.scanPollTimer) { clearInterval(this.scanPollTimer); this.scanPollTimer = null; }
  }

  async openFolderBrowser() {
    this.folderBrowser.classList.remove('hidden');
    const startPath = this.inputDsPath.value.trim() || '~';
    await this.browseTo(startPath);
  }

  async browseTo(path) {
    try {
      const resp = await fetch(`/api/browse?path=${encodeURIComponent(path)}`);
      const data = await resp.json();
      if (data.error) { return; }
      this.browserPath = data.current;
      if (data.home) this.browserHome = data.home;
      this.renderBrowser(data);
    } catch (_) {}
  }

  renderBrowser(data) {
    this.browserCurrentPath.textContent = data.current;
    this.browserBreadcrumbs.textContent = data.current;

    this.browserList.innerHTML = '';
    if (data.dirs.length === 0) {
      this.browserList.innerHTML = '<div class="browser-empty">No subdirectories</div>';
      return;
    }

    data.dirs.forEach(d => {
      const item = document.createElement('div');
      item.className = 'browser-dir-item';

      const icon = document.createElement('span');
      icon.className = 'browser-dir-icon';
      icon.textContent = '\uD83D\uDCC1';

      const name = document.createElement('span');
      name.className = 'browser-dir-name';
      name.textContent = d.name;
      name.title = d.path;

      item.appendChild(icon);
      item.appendChild(name);
      item.addEventListener('click', () => this.browseTo(d.path));
      this.browserList.appendChild(item);
    });
  }

  selectBrowserFolder() {
    if (this.browserPath) {
      this.inputDsPath.value = this.browserPath;
      this.folderBrowser.classList.add('hidden');
    }
  }

  parentOf(p) {
    const parent = p.split('/').slice(0, -1).join('/') || '/';
    return parent === p ? null : parent;
  }

  async createDataset() {
    const name = this.inputDsName.value.trim();
    const folderPath = this.inputDsPath.value.trim();
    if (!name || !folderPath) return;

    try {
      const resp = await fetch('/api/datasets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, folder_path: folderPath })
      });

      if (!resp.ok) {
        const err = await resp.json();
        alert(err.error || 'Failed to create dataset');
        return;
      }

      const ds = await resp.json();
      this.datasets.unshift(ds);
      this.renderDatasetSelect();

      this.scanProgress.classList.remove('hidden');
      this.progressFill.style.width = '0%';
      this.progressText.textContent = 'Scanning...';

      this.pollScanStatus(ds.id);
    } catch (err) {
      alert('Error: ' + err.message);
    }
  }

  async pollScanStatus(datasetId) {
    if (this.scanPollTimer) clearInterval(this.scanPollTimer);

    this.scanPollTimer = setInterval(async () => {
      try {
        const resp = await fetch(`/api/datasets/${datasetId}`);
        const ds = await resp.json();

        const pct = ds.total_images > 0 ? Math.round((ds.scanned_images / ds.total_images) * 100) : 0;
        this.progressFill.style.width = pct + '%';
        this.progressText.textContent = `Scanning... ${ds.scanned_images || 0} / ${ds.total_images || '?'} images`;

        if (ds.status === 'ready') {
          clearInterval(this.scanPollTimer);
    this.scanPollTimer = null;
    this.browserPath = null;
    this.browserHome = null;
          this.progressFill.style.width = '100%';
          this.progressText.textContent = `Done! ${ds.total_images} images found.`;

          const idx = this.datasets.findIndex(d => d.id === datasetId);
          if (idx >= 0) this.datasets[idx] = ds;
          this.renderDatasetSelect();

          setTimeout(() => {
            this.closeModal();
            this.selectDataset(datasetId);
          }, 500);
        }
      } catch (err) {
        clearInterval(this.scanPollTimer);
        this.scanPollTimer = null;
      }
    }, 1500);
  }

  async selectDataset(id) {
    this.datasetSelect.value = id;
    const resp = await fetch(`/api/datasets/${id}`);
    this.currentDataset = await resp.json();

    this.currentPage = 1;
    this.filter = 'all';
    document.querySelectorAll('.filter-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.filter === 'all');
    });

    await this.loadLabelsFromServer();
    await this.loadPage();

    if (this.pageImages.length > 0) {
      await this.selectImage(this.pageImages[0].id);
    } else {
      this.currentImage = null;
      this.annotations = [];
      this.render();
      this.updateAnnotationPanel();
      this.updateStatusBar();
    }
  }

  async loadLabelsFromServer() {
    if (!this.currentDataset) return;
    try {
      const resp = await fetch(`/api/datasets/${this.currentDataset.id}/stats`);
      const stats = await resp.json();
      Object.keys(stats.labels || {}).forEach(l => this.knownLabels.add(l));
      this.updateQuickLabels();
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // Image browsing
  // ------------------------------------------------------------------

  async loadPage() {
    if (!this.currentDataset) {
      this.pageImages = [];
      this.updateImageList();
      return;
    }

    const resp = await fetch(
      `/api/datasets/${this.currentDataset.id}/images?page=${this.currentPage}&per_page=50&filter=${this.filter}`
    );
    const data = await resp.json();

    this.pageImages = data.images;
    this.currentPage = data.page;
    this.totalPages = data.total_pages;
    this.totalImages = data.total;

    this.updateImageList();
    this.updatePagination();
    this.imageCount.textContent = this.totalImages;
  }

  async selectImage(imageId) {
    await this.flushSave();

    try {
      const resp = await fetch(`/api/images/${imageId}`);
      const data = await resp.json();

      this.cancelDrawing();
      this.selectedAnnotationId = null;
      this.undoStack = [];
      this.dirty = false;
      this.updateSaveIndicator();

      const img = new Image();
      img.onload = () => {
        this.currentImage = {
          id: data.id,
          filename: data.filename,
          width: data.width || img.naturalWidth,
          height: data.height || img.naturalHeight,
          element: img
        };
        this.annotations = data.annotations || [];
        this.annotations.forEach(a => {
          const num = parseInt((a.id || '').replace('ann_', ''), 10);
          if (num >= this.nextId) this.nextId = num + 1;
        });

        this.resetZoom();
        this.fitImage();
        this.render();
        this.updateAnnotationPanel();
        this.updateStatusBar();
        this.highlightCurrentImage();
      };
      img.src = `/api/images/${imageId}/file`;
    } catch (err) {
      console.error('Failed to load image:', err);
    }
  }

  async nextUnannotated() {
    if (!this.currentDataset) return;
    await this.flushSave();

    const afterId = this.currentImage ? this.currentImage.id : 0;
    try {
      const resp = await fetch(
        `/api/datasets/${this.currentDataset.id}/next-unannotated?after=${afterId}`
      );
      const data = await resp.json();
      if (data) {
        await this.selectImage(data.id);
      } else {
        alert('All images have been annotated!');
      }
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // Canvas
  // ------------------------------------------------------------------

  resizeCanvas() {
    const rect = this.canvasWrapper.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.canvas.style.width = rect.width + 'px';
    this.canvas.style.height = rect.height + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.displayWidth = rect.width;
    this.displayHeight = rect.height;
    if (this.currentImage?.element) this.fitImage();
  }

  fitImage() {
    if (!this.currentImage?.element) return;
    const pad = 20;
    const cw = this.displayWidth - pad * 2;
    const ch = this.displayHeight - pad * 2;
    const iw = this.currentImage.width;
    const ih = this.currentImage.height;
    this.baseScale = Math.min(cw / iw, ch / ih);
    this.offsetX = (this.displayWidth - iw * this.baseScale) / 2;
    this.offsetY = (this.displayHeight - ih * this.baseScale) / 2;
  }

  resetZoom() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }

  canvasToImage(cx, cy) {
    const s = this.baseScale * this.zoom;
    return { x: (cx - this.offsetX - this.panX) / s, y: (cy - this.offsetY - this.panY) / s };
  }

  imageToCanvas(ix, iy) {
    const s = this.baseScale * this.zoom;
    return { x: ix * s + this.offsetX + this.panX, y: iy * s + this.offsetY + this.panY };
  }

  getCanvasPos(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  render() {
    const ctx = this.ctx;
    const w = this.displayWidth;
    const h = this.displayHeight;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#080808';
    ctx.fillRect(0, 0, w, h);

    if (!this.currentImage?.element) {
      ctx.fillStyle = '#444';
      ctx.font = '14px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.currentDataset ? 'Select an image to annotate' : 'Create or select a dataset', w / 2, h / 2);
      return;
    }

    ctx.save();
    const s = this.baseScale * this.zoom;
    ctx.translate(this.offsetX + this.panX, this.offsetY + this.panY);
    ctx.scale(s, s);
    ctx.drawImage(this.currentImage.element, 0, 0);
    ctx.restore();

    this.annotations.forEach((ann, i) => {
      this.drawAnnotation(ann, COLORS[i % COLORS.length], ann.id === this.selectedAnnotationId);
    });

    if (this.currentTool === 'bbox' && this.isDrawing && this.drawStart && this.drawCurrent) {
      this.drawTempBBox();
    }
    if (this.currentTool === 'polygon' && this.polygonPoints.length > 0) {
      this.drawTempPolygon();
    }
  }

  drawAnnotation(ann, color, selected) {
    const ctx = this.ctx;
    if (ann.type === 'bbox') {
      const [x, y, w, h] = ann.bbox;
      const tl = this.imageToCanvas(x, y);
      const br = this.imageToCanvas(x + w, y + h);
      const rw = br.x - tl.x;
      const rh = br.y - tl.y;

      ctx.strokeStyle = color;
      ctx.lineWidth = selected ? 2.5 : 1.5;
      ctx.strokeRect(tl.x, tl.y, rw, rh);

      if (selected) {
        ctx.fillStyle = color + '18';
        ctx.fillRect(tl.x, tl.y, rw, rh);
        const hs = 6;
        [[tl.x, tl.y], [tl.x + rw, tl.y], [tl.x, tl.y + rh], [tl.x + rw, tl.y + rh]].forEach(([cx, cy]) => {
          ctx.fillStyle = color;
          ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
        });
      }
      this.drawLabel(ann.labels, tl.x, tl.y, color);
    } else if (ann.type === 'polygon' && ann.points.length >= 2) {
      ctx.beginPath();
      const first = this.imageToCanvas(ann.points[0][0], ann.points[0][1]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < ann.points.length; i++) {
        const p = this.imageToCanvas(ann.points[i][0], ann.points[i][1]);
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.strokeStyle = color;
      ctx.lineWidth = selected ? 2.5 : 1.5;
      ctx.stroke();

      if (selected) {
        ctx.fillStyle = color + '18';
        ctx.fill();
        ann.points.forEach(([px, py]) => {
          const cp = this.imageToCanvas(px, py);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(cp.x, cp.y, 4, 0, Math.PI * 2);
          ctx.fill();
        });
      }
      this.drawLabel(ann.labels, first.x, first.y, color);
    }
  }

  drawLabel(labels, x, y, color) {
    if (!labels || labels.length === 0) return;
    const ctx = this.ctx;
    const text = labels.join(', ');
    ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, sans-serif';
    const m = ctx.measureText(text);
    const pad = 5;
    const h = 18;
    const lx = x - 1;
    const ly = y - h - 2;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(lx, ly, m.width + pad * 2, h, 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx + pad, ly + h / 2);
  }

  drawTempBBox() {
    const ctx = this.ctx;
    const s = this.imageToCanvas(this.drawStart.x, this.drawStart.y);
    const c = this.imageToCanvas(this.drawCurrent.x, this.drawCurrent.y);
    ctx.strokeStyle = '#4a9eff';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(s.x, s.y, c.x - s.x, c.y - s.y);
    ctx.setLineDash([]);
    ctx.fillStyle = '#4a9eff12';
    ctx.fillRect(s.x, s.y, c.x - s.x, c.y - s.y);
    const w = Math.abs(this.drawCurrent.x - this.drawStart.x);
    const h = Math.abs(this.drawCurrent.y - this.drawStart.y);
    ctx.fillStyle = '#aaa';
    ctx.font = '11px -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`${Math.round(w)} x ${Math.round(h)}`, s.x + 4, s.y + 4);
  }

  drawTempPolygon() {
    const ctx = this.ctx;
    const pts = this.polygonPoints;
    ctx.strokeStyle = '#4a9eff';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    const first = this.imageToCanvas(pts[0][0], pts[0][1]);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < pts.length; i++) {
      const p = this.imageToCanvas(pts[i][0], pts[i][1]);
      ctx.lineTo(p.x, p.y);
    }
    if (this.drawCurrent) {
      const cur = this.imageToCanvas(this.drawCurrent.x, this.drawCurrent.y);
      ctx.lineTo(cur.x, cur.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    pts.forEach(([px, py], i) => {
      const cp = this.imageToCanvas(px, py);
      ctx.fillStyle = i === 0 ? '#ff6384' : '#4a9eff';
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, i === 0 ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    });

    if (this.drawCurrent && pts.length >= 3) {
      const fc = this.imageToCanvas(pts[0][0], pts[0][1]);
      const cc = this.imageToCanvas(this.drawCurrent.x, this.drawCurrent.y);
      if (Math.hypot(fc.x - cc.x, fc.y - cc.y) < CLOSE_THRESHOLD) {
        ctx.strokeStyle = '#4a9eff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(fc.x, fc.y, 10, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  // ------------------------------------------------------------------
  // Mouse events
  // ------------------------------------------------------------------

  onWheel(e) {
    e.preventDefault();
    if (!this.currentImage?.element) return;
    const pos = this.getCanvasPos(e);
    const before = this.canvasToImage(pos.x, pos.y);
    this.zoom = Math.max(0.1, Math.min(30, this.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
    const after = this.canvasToImage(pos.x, pos.y);
    const s = this.baseScale * this.zoom;
    this.panX += (after.x - before.x) * s;
    this.panY += (after.y - before.y) * s;
    this.render();
    this.updateStatusBar();
  }

  onMouseDown(e) {
    const pos = this.getCanvasPos(e);
    if (e.button === 1 || e.button === 2) {
      this.isPanning = true;
      this.panStart = { x: pos.x, y: pos.y, panX: this.panX, panY: this.panY };
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0 || !this.currentImage?.element) return;
    const imgPos = this.canvasToImage(pos.x, pos.y);

    if (this.currentTool === 'bbox') {
      this.isDrawing = true;
      this.drawStart = { x: imgPos.x, y: imgPos.y };
      this.drawCurrent = { x: imgPos.x, y: imgPos.y };
    } else if (this.currentTool === 'polygon') {
      if (this.polygonPoints.length >= 3) {
        const first = this.imageToCanvas(this.polygonPoints[0][0], this.polygonPoints[0][1]);
        if (Math.hypot(pos.x - first.x, pos.y - first.y) < CLOSE_THRESHOLD) {
          this.finishPolygon();
          return;
        }
      }
      this.polygonPoints.push([imgPos.x, imgPos.y]);
      this.render();
    } else if (this.currentTool === 'select') {
      const handle = this.getHandleAtPosition(pos);
      if (handle) {
        this.dragMode = handle.mode;
        this.dragStartImg = imgPos;
        const ann = this.annotations.find(a => a.id === this.selectedAnnotationId);
        this.dragOriginal = ann.type === 'bbox'
          ? { bbox: [...ann.bbox] }
          : { points: ann.points.map(p => [...p]) };
        this.pushUndo();
      } else if (this.selectedAnnotationId) {
        const selectedAnn = this.annotations.find(a => a.id === this.selectedAnnotationId);
        if (selectedAnn && this.isPointInAnnotation(imgPos, selectedAnn)) {
          this.dragMode = 'move';
          this.dragStartImg = imgPos;
          this.dragOriginal = selectedAnn.type === 'bbox'
            ? { bbox: [...selectedAnn.bbox] }
            : { points: selectedAnn.points.map(p => [...p]) };
          this.pushUndo();
        } else {
          this.selectAtPosition(imgPos);
        }
      } else {
        this.selectAtPosition(imgPos);
      }
    }
  }

  onMouseMove(e) {
    const pos = this.getCanvasPos(e);
    if (this.isPanning) {
      this.panX = this.panStart.panX + (pos.x - this.panStart.x);
      this.panY = this.panStart.panY + (pos.y - this.panStart.y);
      this.render();
      return;
    }
    if (!this.currentImage?.element) return;
    const imgPos = this.canvasToImage(pos.x, pos.y);
    const clamped = {
      x: Math.max(0, Math.min(this.currentImage.width, imgPos.x)),
      y: Math.max(0, Math.min(this.currentImage.height, imgPos.y))
    };
    if (this.currentTool === 'bbox' && this.isDrawing) {
      this.drawCurrent = clamped;
      this.render();
    } else if (this.currentTool === 'polygon' && this.polygonPoints.length > 0) {
      this.drawCurrent = imgPos;
      this.render();
    }

    if (this.dragMode) {
      const ann = this.annotations.find(a => a.id === this.selectedAnnotationId);
      if (!ann) return;
      const dx = imgPos.x - this.dragStartImg.x;
      const dy = imgPos.y - this.dragStartImg.y;

      if (this.dragMode === 'move') {
        if (ann.type === 'bbox') {
          ann.bbox = [
            this.dragOriginal.bbox[0] + dx,
            this.dragOriginal.bbox[1] + dy,
            this.dragOriginal.bbox[2],
            this.dragOriginal.bbox[3]
          ];
        } else if (ann.type === 'polygon') {
          ann.points = this.dragOriginal.points.map(([px, py]) => [px + dx, py + dy]);
        }
        this.canvas.style.cursor = 'grabbing';
      } else if (this.dragMode.startsWith('resize-')) {
        const orig = this.dragOriginal.bbox;
        const corner = this.dragMode.slice(7);
        let fixedX, fixedY;
        if (corner === 'tl') { fixedX = orig[0] + orig[2]; fixedY = orig[1] + orig[3]; }
        else if (corner === 'tr') { fixedX = orig[0]; fixedY = orig[1] + orig[3]; }
        else if (corner === 'bl') { fixedX = orig[0] + orig[2]; fixedY = orig[1]; }
        else { fixedX = orig[0]; fixedY = orig[1]; }
        const ncx = Math.max(0, Math.min(this.currentImage.width, imgPos.x));
        const ncy = Math.max(0, Math.min(this.currentImage.height, imgPos.y));
        ann.bbox = [
          Math.round(Math.min(fixedX, ncx)),
          Math.round(Math.min(fixedY, ncy)),
          Math.round(Math.abs(fixedX - ncx)),
          Math.round(Math.abs(fixedY - ncy))
        ];
        this.canvas.style.cursor = (corner === 'tl' || corner === 'br') ? 'nwse-resize' : 'nesw-resize';
      } else if (this.dragMode.startsWith('point-')) {
        const pi = parseInt(this.dragMode.slice(6));
        ann.points[pi] = [Math.round(clamped.x), Math.round(clamped.y)];
        this.canvas.style.cursor = 'grabbing';
      }
      this.render();
      return;
    }

    if (this.currentTool === 'select' && !this.isDrawing) {
      const handle = this.getHandleAtPosition(pos);
      if (handle) {
        if (handle.mode.startsWith('resize')) {
          const corner = handle.mode.slice(7);
          this.canvas.style.cursor = (corner === 'tl' || corner === 'br') ? 'nwse-resize' : 'nesw-resize';
        } else {
          this.canvas.style.cursor = 'grab';
        }
      } else if (this.selectedAnnotationId) {
        const ann = this.annotations.find(a => a.id === this.selectedAnnotationId);
        if (ann && this.isPointInAnnotation(imgPos, ann)) {
          this.canvas.style.cursor = 'move';
        } else {
          this.canvas.style.cursor = 'default';
        }
      } else {
        this.canvas.style.cursor = 'default';
      }
    }
  }

  onMouseUp(e) {
    if (this.isPanning) {
      this.isPanning = false;
      this.canvas.style.cursor = this.getCursor();
      return;
    }
    if (e.button !== 0) return;
    if (this.dragMode) {
      this.dragMode = null;
      this.dragStartImg = null;
      this.dragOriginal = null;
      this.canvas.style.cursor = this.getCursor();
      this.markDirty();
      this.render();
      return;
    }
    if (this.currentTool === 'bbox' && this.isDrawing) this.finishBBox();
  }

  onDoubleClick(e) {
    if (this.currentTool === 'polygon' && this.polygonPoints.length >= 3) this.finishPolygon();
  }

  // ------------------------------------------------------------------
  // Tool actions
  // ------------------------------------------------------------------

  finishBBox() {
    if (!this.drawStart || !this.drawCurrent) { this.isDrawing = false; return; }
    const x = Math.min(this.drawStart.x, this.drawCurrent.x);
    const y = Math.min(this.drawStart.y, this.drawCurrent.y);
    const w = Math.abs(this.drawCurrent.x - this.drawStart.x);
    const h = Math.abs(this.drawCurrent.y - this.drawStart.y);
    this.isDrawing = false;
    this.drawStart = null;
    this.drawCurrent = null;
    if (w < 3 || h < 3) { this.render(); return; }

    const id = 'ann_' + this.nextId++;
    const labels = [...this.lastLabels];
    this.pushUndo();
    this.annotations.push({
      id, type: 'bbox',
      bbox: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)],
      labels
    });
    this.selectedAnnotationId = id;
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
    this.updateStatusBar();
  }

  finishPolygon() {
    if (this.polygonPoints.length < 3) { this.cancelDrawing(); return; }
    const id = 'ann_' + this.nextId++;
    const labels = [...this.lastLabels];
    this.pushUndo();
    this.annotations.push({
      id, type: 'polygon',
      points: this.polygonPoints.map(([x, y]) => [Math.round(x), Math.round(y)]),
      labels
    });
    this.selectedAnnotationId = id;
    this.polygonPoints = [];
    this.drawCurrent = null;
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
    this.updateStatusBar();
  }

  cancelDrawing() {
    if (this.dragMode) {
      this.dragMode = null;
      this.dragStartImg = null;
      this.dragOriginal = null;
      this.markDirty();
    }
    this.isDrawing = false;
    this.drawStart = null;
    this.drawCurrent = null;
    this.polygonPoints = [];
    this.render();
  }

  selectAtPosition(imgPos) {
    let found = null;
    for (let i = this.annotations.length - 1; i >= 0; i--) {
      if (this.isPointInAnnotation(imgPos, this.annotations[i])) { found = this.annotations[i].id; break; }
    }
    this.selectedAnnotationId = found;
    if (found) {
      const ann = this.annotations.find(a => a.id === found);
      if (ann) this.lastLabels = [...ann.labels];
    }
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
  }

  getHandleAtPosition(canvasPos) {
    if (!this.selectedAnnotationId) return null;
    const ann = this.annotations.find(a => a.id === this.selectedAnnotationId);
    if (!ann) return null;
    const TH = 8;
    if (ann.type === 'bbox') {
      const [x, y, w, h] = ann.bbox;
      const corners = [
        { name: 'tl', ix: x, iy: y },
        { name: 'tr', ix: x + w, iy: y },
        { name: 'bl', ix: x, iy: y + h },
        { name: 'br', ix: x + w, iy: y + h },
      ];
      for (const c of corners) {
        const cp = this.imageToCanvas(c.ix, c.iy);
        if (Math.hypot(canvasPos.x - cp.x, canvasPos.y - cp.y) < TH) {
          return { mode: 'resize-' + c.name };
        }
      }
    } else if (ann.type === 'polygon') {
      for (let i = 0; i < ann.points.length; i++) {
        const cp = this.imageToCanvas(ann.points[i][0], ann.points[i][1]);
        if (Math.hypot(canvasPos.x - cp.x, canvasPos.y - cp.y) < TH) {
          return { mode: 'point-' + i };
        }
      }
    }
    return null;
  }

  isPointInAnnotation(pt, ann) {
    if (ann.type === 'bbox') {
      const [x, y, w, h] = ann.bbox;
      return pt.x >= x && pt.x <= x + w && pt.y >= y && pt.y <= y + h;
    } else if (ann.type === 'polygon') {
      return this.pointInPolygon(pt, ann.points);
    }
    return false;
  }

  pointInPolygon(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < (xj - xi) * (pt.y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  setTool(tool) {
    this.cancelDrawing();
    this.currentTool = tool;
    this.canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    document.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
    this.updateStatusBar();
  }

  getCursor() { return this.currentTool === 'select' ? 'default' : 'crosshair'; }

  // ------------------------------------------------------------------
  // Annotation CRUD
  // ------------------------------------------------------------------

  deleteAnnotation(id) {
    const idx = this.annotations.findIndex(a => a.id === id);
    if (idx === -1) return;
    this.pushUndo();
    this.annotations.splice(idx, 1);
    if (this.selectedAnnotationId === id) this.selectedAnnotationId = null;
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
    this.updateStatusBar();
  }

  addLabel() {
    const text = this.labelInput.value.trim();
    if (!text || !this.selectedAnnotationId) return;
    const ann = this.annotations.find(a => a.id === this.selectedAnnotationId);
    if (!ann || ann.labels.includes(text)) return;
    this.pushUndo();
    ann.labels.push(text);
    this.knownLabels.add(text);
    this.lastLabels = [...ann.labels];
    this.labelInput.value = '';
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
  }

  removeLabel(annId, label) {
    const ann = this.annotations.find(a => a.id === annId);
    if (!ann) return;
    this.pushUndo();
    ann.labels = ann.labels.filter(l => l !== label);
    this.lastLabels = [...ann.labels];
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
  }

  toggleLabel(label) {
    if (!this.selectedAnnotationId) return;
    const ann = this.annotations.find(a => a.id === this.selectedAnnotationId);
    if (!ann) return;
    this.pushUndo();
    if (ann.labels.includes(label)) {
      ann.labels = ann.labels.filter(l => l !== label);
    } else {
      ann.labels.push(label);
    }
    this.lastLabels = [...ann.labels];
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateQuickLabels();
  }

  // ------------------------------------------------------------------
  // Save
  // ------------------------------------------------------------------

  markDirty() {
    this.dirty = true;
    this.updateSaveIndicator();
    clearTimeout(this.saveTimeout);
    this.saveTimeout = setTimeout(() => this.flushSave(), 3000);
  }

  updateSaveIndicator() {
    this.saveIndicator.className = this.saving ? 'save-saving' : this.dirty ? 'save-dirty' : 'save-saved';
    this.saveIndicator.textContent = this.saving ? 'Saving...' : this.dirty ? 'Unsaved' : 'Saved';
  }

  async flushSave() {
    clearTimeout(this.saveTimeout);
    if (!this.dirty || !this.currentImage) return;
    this.saving = true;
    this.updateSaveIndicator();
    try {
      await fetch(`/api/images/${this.currentImage.id}/annotations`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ annotations: this.annotations })
      });
      this.dirty = false;
    } catch (err) {
      console.error('Save failed:', err);
    }
    this.saving = false;
    this.updateSaveIndicator();
    this.renderDatasetSelect();
    this.refreshPageSilently();
  }

  async refreshPageSilently() {
    if (!this.currentDataset) return;
    try {
      const resp = await fetch(
        `/api/datasets/${this.currentDataset.id}/images?page=${this.currentPage}&per_page=50&filter=${this.filter}`
      );
      const data = await resp.json();
      this.pageImages = data.images;
      this.updateImageList();
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // Undo
  // ------------------------------------------------------------------

  pushUndo() {
    this.undoStack.push({
      annotations: JSON.parse(JSON.stringify(this.annotations)),
      selectedId: this.selectedAnnotationId
    });
    if (this.undoStack.length > 50) this.undoStack.shift();
  }

  undo() {
    if (this.undoStack.length === 0) return;
    const state = this.undoStack.pop();
    this.annotations = state.annotations;
    this.selectedAnnotationId = state.selectedId;
    this.markDirty();
    this.render();
    this.updateAnnotationPanel();
    this.updateStatusBar();
  }

  // ------------------------------------------------------------------
  // Keyboard
  // ------------------------------------------------------------------

  onKeyDown(e) {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.selectedAnnotationId) this.deleteAnnotation(this.selectedAnnotationId);
    } else if (e.key === 'Escape') {
      if (this.dragMode) {
        this.undo();
        this.dragMode = null;
        this.dragStartImg = null;
        this.dragOriginal = null;
      } else {
        this.cancelDrawing();
      }
      this.selectedAnnotationId = null;
      this.render();
      this.updateAnnotationPanel();
      this.updateQuickLabels();
    } else if (e.key === 'a' && !e.ctrlKey && !e.metaKey) {
      this.setTool('bbox');
    } else if (e.key === 'p' && !e.ctrlKey && !e.metaKey) {
      this.setTool('polygon');
    } else if ((e.key === 'v' || e.key === 's') && !e.ctrlKey && !e.metaKey) {
      this.setTool('select');
    } else if (e.key === 'z' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.undo();
    } else if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.flushSave();
    } else if (e.key === 'n' && !e.ctrlKey && !e.metaKey) {
      this.nextUnannotated();
    } else if (e.key === 'ArrowRight') {
      this.navigateImage(1);
    } else if (e.key === 'ArrowLeft') {
      this.navigateImage(-1);
    }
  }

  async navigateImage(direction) {
    if (!this.currentImage || this.pageImages.length === 0) return;
    const idx = this.pageImages.findIndex(p => p.id === this.currentImage.id);
    const nextIdx = idx + direction;
    if (nextIdx >= 0 && nextIdx < this.pageImages.length) {
      await this.selectImage(this.pageImages[nextIdx].id);
    } else if (nextIdx >= this.pageImages.length && this.currentPage < this.totalPages) {
      this.currentPage++;
      await this.loadPage();
      if (this.pageImages.length > 0) await this.selectImage(this.pageImages[0].id);
    } else if (nextIdx < 0 && this.currentPage > 1) {
      this.currentPage--;
      await this.loadPage();
      if (this.pageImages.length > 0) await this.selectImage(this.pageImages[this.pageImages.length - 1].id);
    }
  }

  // ------------------------------------------------------------------
  // Export
  // ------------------------------------------------------------------

  async exportCOCO() {
    if (!this.currentDataset) return;
    await this.flushSave();
    try {
      const resp = await fetch(`/api/datasets/${this.currentDataset.id}/export-coco`);
      const coco = await resp.json();
      if (coco.error) { alert(coco.error); return; }
      if (coco.annotations.length === 0) { alert('No annotations to export.'); return; }
      const blob = new Blob([JSON.stringify(coco, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.currentDataset.name}_coco.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert('Export failed: ' + err.message);
    }
  }

  openImportModal() {
    if (!this.currentDataset) { alert('Select a dataset first.'); return; }
    this.importFile = null;
    this.importFileInput.value = '';
    this.importFileInfo.classList.add('hidden');
    this.importDropZone.classList.remove('hidden');
    this.importResult.classList.add('hidden');
    this.importResult.className = 'hidden';
    this.importBtnGo.disabled = true;
    this.importMergeMode.value = 'replace';
    this.importModalOverlay.classList.remove('hidden');
  }

  closeImportModal() {
    this.importModalOverlay.classList.add('hidden');
    this.importFile = null;
  }

  handleImportFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.json')) {
      this.showImportResult('Please select a .json file.', true);
      return;
    }
    this.importFile = file;
    this.importFileName.textContent = file.name + ' (' + (file.size / 1024).toFixed(1) + ' KB)';
    this.importDropZone.classList.add('hidden');
    this.importFileInfo.classList.remove('hidden');
    this.importBtnGo.disabled = false;
    this.importResult.classList.add('hidden');
  }

  clearImportFile() {
    this.importFile = null;
    this.importFileInput.value = '';
    this.importFileInfo.classList.add('hidden');
    this.importDropZone.classList.remove('hidden');
    this.importBtnGo.disabled = true;
    this.importResult.classList.add('hidden');
  }

  async doImport() {
    if (!this.importFile || !this.currentDataset) return;
    this.importBtnGo.disabled = true;
    this.importBtnGo.textContent = 'Importing...';

    try {
      const formData = new FormData();
      formData.append('file', this.importFile);
      formData.append('merge', this.importMergeMode.value);

      const resp = await fetch(`/api/datasets/${this.currentDataset.id}/import-coco`, {
        method: 'POST',
        body: formData
      });
      const result = await resp.json();

      if (!resp.ok) {
        this.showImportResult(result.error || 'Import failed.', true);
        this.importBtnGo.disabled = false;
        this.importBtnGo.textContent = 'Import';
        return;
      }

      const msgs = [];
      msgs.push(`${result.imported_images} image${result.imported_images !== 1 ? 's' : ''} updated`);
      msgs.push(`${result.imported_annotations} annotation${result.imported_annotations !== 1 ? 's' : ''} imported`);
      if (result.skipped_images > 0) msgs.push(`${result.skipped_images} image${result.skipped_images !== 1 ? 's' : ''} not found in dataset`);
      this.showImportResult(msgs.join('<br>'), false);

      await this.loadDatasets();
      await this.loadLabelsFromServer();
      await this.loadPage();
      if (this.currentImage) await this.selectImage(this.currentImage.id);
    } catch (err) {
      this.showImportResult('Network error: ' + err.message, true);
    }

    this.importBtnGo.disabled = false;
    this.importBtnGo.textContent = 'Import';
  }

  showImportResult(msg, isError) {
    this.importResult.className = isError ? 'import-error' : 'import-success';
    this.importResult.innerHTML = msg;
    this.importResult.classList.remove('hidden');
  }

  // ------------------------------------------------------------------
  // UI updates
  // ------------------------------------------------------------------

  updateImageList() {
    this.imageList.innerHTML = '';
    if (!this.currentDataset || this.pageImages.length === 0) {
      this.imageList.innerHTML = '<div class="empty-state">' +
        (this.currentDataset ? 'No images match this filter' : 'Select or create a dataset') + '</div>';
      return;
    }

    this.pageImages.forEach(img => {
      const item = document.createElement('div');
      item.className = 'image-item' + (this.currentImage && img.id === this.currentImage.id ? ' active' : '');
      item.dataset.imageId = img.id;

      const thumb = document.createElement('div');
      thumb.className = 'image-thumb';
      const thumbImg = document.createElement('img');
      thumbImg.src = `/api/images/${img.id}/file?size=thumb`;
      thumbImg.loading = 'lazy';
      thumb.appendChild(thumbImg);

      if (img.annotated) {
        const badge = document.createElement('span');
        badge.className = 'ann-badge';
        badge.textContent = '\u2713';
        thumb.appendChild(badge);
      }

      const name = document.createElement('div');
      name.className = 'image-name';
      name.textContent = img.filename;
      name.title = img.filename;

      item.appendChild(thumb);
      item.appendChild(name);
      item.addEventListener('click', () => this.selectImage(img.id));
      this.imageList.appendChild(item);
    });
  }

  highlightCurrentImage() {
    this.imageList.querySelectorAll('.image-item').forEach(el => {
      el.classList.toggle('active', this.currentImage && parseInt(el.dataset.imageId) === this.currentImage.id);
    });
  }

  updatePagination() {
    this.pagination.classList.toggle('hidden', this.totalPages <= 1);
    document.getElementById('btn-prev-page').disabled = this.currentPage <= 1;
    document.getElementById('btn-next-page').disabled = this.currentPage >= this.totalPages;
    this.pageInfo.textContent = `${this.currentPage} / ${this.totalPages}`;
  }

  updateAnnotationPanel() {
    this.annotationList.innerHTML = '';

    if (!this.currentImage) {
      this.annotationList.innerHTML = '<div class="empty-state">No image selected</div>';
      this.labelEditor.classList.add('hidden');
      return;
    }

    if (this.annotations.length === 0) {
      this.annotationList.innerHTML = '<div class="empty-state">Draw a bounding box or polygon to annotate</div>';
      this.labelEditor.classList.add('hidden');
      return;
    }

    this.annotations.forEach((ann, i) => {
      const color = COLORS[i % COLORS.length];
      const selected = ann.id === this.selectedAnnotationId;

      const item = document.createElement('div');
      item.className = 'ann-item' + (selected ? ' selected' : '');
      item.style.borderLeftColor = color;

      const header = document.createElement('div');
      header.className = 'ann-item-header';

      const typeIcon = document.createElement('span');
      typeIcon.className = 'ann-type';
      typeIcon.textContent = ann.type === 'bbox' ? '\u25A1' : '\u2B20';

      const labelsEl = document.createElement('span');
      labelsEl.className = 'ann-labels-text';
      labelsEl.textContent = ann.labels.length > 0 ? ann.labels.join(', ') : '(unlabeled)';

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'ann-delete-btn';
      deleteBtn.textContent = '\u00D7';
      deleteBtn.addEventListener('click', (e) => { e.stopPropagation(); this.deleteAnnotation(ann.id); });

      header.appendChild(typeIcon);
      header.appendChild(labelsEl);
      header.appendChild(deleteBtn);
      item.appendChild(header);

      if (ann.labels.length > 0) {
        const tags = document.createElement('div');
        tags.className = 'label-tags';
        ann.labels.forEach(label => {
          const tag = document.createElement('span');
          tag.className = 'label-tag';
          tag.textContent = label;
          tag.style.backgroundColor = color + '25';
          tag.style.borderColor = color + '60';
          if (selected) {
            const remove = document.createElement('span');
            remove.className = 'tag-remove';
            remove.textContent = '\u00D7';
            remove.addEventListener('click', (e) => { e.stopPropagation(); this.removeLabel(ann.id, label); });
            tag.appendChild(remove);
          }
          tags.appendChild(tag);
        });
        item.appendChild(tags);
      }

      item.addEventListener('click', () => {
        this.selectedAnnotationId = ann.id;
        this.lastLabels = [...ann.labels];
        this.render();
        this.updateAnnotationPanel();
        this.updateQuickLabels();
      });
      this.annotationList.appendChild(item);
    });

    this.labelEditor.classList.toggle('hidden', !this.selectedAnnotationId);
  }

  updateQuickLabels() {
    this.quickLabelsList.innerHTML = '';
    this.qlCount.textContent = this.knownLabels.size;

    if (this.knownLabels.size === 0) {
      this.quickLabelsList.innerHTML = '<div class="ql-empty">Type a new label below to start</div>';
      return;
    }

    const selectedLabels = this.selectedAnnotationId
      ? (this.annotations.find(a => a.id === this.selectedAnnotationId)?.labels || [])
      : [];

    Array.from(this.knownLabels).sort().forEach(label => {
      const active = selectedLabels.includes(label);
      const btn = document.createElement('button');
      btn.className = 'ql-btn' + (active ? ' ql-active' : '');
      btn.textContent = label;
      btn.addEventListener('click', () => this.toggleLabel(label));
      this.quickLabelsList.appendChild(btn);
    });
  }

  updateStatusBar() {
    const toolNames = { select: 'Select', bbox: 'Bounding Box', polygon: 'Polygon' };
    this.statusTool.textContent = toolNames[this.currentTool] || this.currentTool;
    if (this.currentImage) {
      this.statusImage.textContent = `${this.currentImage.filename} (${this.currentImage.width}\u00D7${this.currentImage.height})`;
    } else {
      this.statusImage.textContent = 'No image loaded';
    }
    this.statusAnnotations.textContent = `${this.annotations.length} annotation${this.annotations.length !== 1 ? 's' : ''}`;
    this.statusZoom.textContent = `${Math.round(this.zoom * 100)}%`;
  }
}

document.addEventListener('DOMContentLoaded', () => { app = new AnnotationApp(); });
