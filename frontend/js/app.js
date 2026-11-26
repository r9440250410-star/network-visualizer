/**
 * Main UI Controller: Instant cached rendering, non-blocking scan,
 * Aptos Narrow theme, auto-detect fingerprint, and drag-and-move layout.
 */

class AppController {
  constructor() {
    this.currentAuth = null;
    this.testedAuthResult = null;
    this.latestTopology = null;
    this.lastDetectedFingerprint = null;
    this.lastStateVersion = 1;
    this.ruleCurrentPage = 1;
    this.rulePageSize = 10;
    this.currentInspectedSubnetCidr = '';

    try {
      this.visualizer = window.visualizer || new OCIVisualizer('canvas-container', 'canvas-world', 'network-svg-layer');
    } catch (e) {
      console.warn('Visualizer early init deferred:', e);
    }

    try {
      this.flowSimulator = new FlowSimulator(this.visualizer);
    } catch (e) {
      console.error('FlowSimulator init failed:', e);
    }

    try {
      this.initTheme();
    } catch (e) {
      console.error('Theme init failed:', e);
    }

    try {
      this.initLogin();
    } catch (e) {
      console.error('Login init failed:', e);
    }

    try {
      this.bindEvents();
    } catch (e) {
      console.error('Bind events failed:', e);
    }

    try {
      this.loadInitialState();
    } catch (e) {
      console.error('Load initial state failed:', e);
    }

    try {
      this.initRuleInspector();
    } catch (e) {
      console.error('Init rule inspector failed:', e);
    }

    try {
      this.setupAutoSync();
    } catch (e) {
      console.error('Setup auto sync failed:', e);
    }
  }

  getVisualizer() {
    if (!this.visualizer) {
      if (window.visualizer) {
        this.visualizer = window.visualizer;
      } else if (typeof OCIVisualizer === 'function') {
        try {
          this.visualizer = new OCIVisualizer('canvas-container', 'canvas-world', 'network-svg-layer');
        } catch (e) {
          console.error('Failed to instantiate OCIVisualizer on demand:', e);
        }
      }
    }
    return this.visualizer;
  }

  // ==================== UI LOGIN & SESSION MANAGEMENT ====================
  initLogin() {
    const loginModal = document.getElementById('app-login-modal');
    const adminBadge = document.getElementById('admin-user-badge');
    const loginForm = document.getElementById('form-login');
    const errorMsg = document.getElementById('login-error-msg');
    const logoutBtn = document.getElementById('btn-logout');

    const isAuthenticated = localStorage.getItem('oci_ui_authenticated') === 'true';

    if (isAuthenticated) {
      if (loginModal) loginModal.classList.add('hidden');
      if (adminBadge) adminBadge.classList.remove('hidden');
    } else {
      if (loginModal) loginModal.classList.remove('hidden');
      if (adminBadge) adminBadge.classList.add('hidden');
    }

    loginForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const u = document.getElementById('login-username')?.value.trim();
      const p = document.getElementById('login-password')?.value.trim();

      if (u === 'admin' && p === 'admin') {
        localStorage.setItem('oci_ui_authenticated', 'true');
        if (errorMsg) errorMsg.classList.add('hidden');
        if (loginModal) loginModal.classList.add('hidden');
        if (adminBadge) adminBadge.classList.remove('hidden');
        if (window.lucide) window.lucide.createIcons();
      } else {
        if (errorMsg) {
          errorMsg.innerText = 'Invalid username or password. Please use admin / admin.';
          errorMsg.classList.remove('hidden');
        }
      }
    });

    logoutBtn?.addEventListener('click', () => {
      localStorage.removeItem('oci_ui_authenticated');
      if (adminBadge) adminBadge.classList.add('hidden');
      if (loginModal) loginModal.classList.remove('hidden');
      if (window.lucide) window.lucide.createIcons();
    });
  }

  // ==================== THEME MANAGEMENT ====================
  initTheme() {
    const savedTheme = localStorage.getItem('oci_theme') || 'light';
    this.setTheme(savedTheme, false);

    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const isDark = document.documentElement.classList.contains('dark');
        const nextTheme = isDark ? 'light' : 'dark';
        this.setTheme(nextTheme, true);
      });
    }
  }

  setTheme(theme, persistToDb = true) {
    const icon = document.getElementById('theme-icon');
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
      if (icon) icon.setAttribute('data-lucide', 'sun');
    } else {
      document.documentElement.classList.remove('dark');
      if (icon) icon.setAttribute('data-lucide', 'moon');
    }
    localStorage.setItem('oci_theme', theme);
    if (window.lucide) window.lucide.createIcons();
    this.getVisualizer()?.renderEdges();

    if (persistToDb && window.API) {
      API.saveState({ theme }).catch(e => console.warn('Theme persist warning:', e));
    }
  }

  // ==================== EVENT BINDINGS ====================
  bindEvents() {
    // Zoom & Layout controls
    document.getElementById('btn-zoom-in')?.addEventListener('click', () => this.getVisualizer()?.zoomIn());
    document.getElementById('btn-zoom-out')?.addEventListener('click', () => this.getVisualizer()?.zoomOut());
    document.getElementById('btn-zoom-reset')?.addEventListener('click', () => this.getVisualizer()?.resetZoom());
    document.getElementById('btn-reset-layout')?.addEventListener('click', () => this.getVisualizer()?.resetLayout());

    // Settings Modal
    document.getElementById('btn-open-settings')?.addEventListener('click', () => this.openSettingsModal());
    document.getElementById('btn-empty-connect')?.addEventListener('click', () => this.openSettingsModal());
    document.getElementById('btn-close-settings-modal')?.addEventListener('click', () => this.closeSettingsModal());
    document.getElementById('btn-cancel-settings')?.addEventListener('click', () => this.closeSettingsModal());

    // File upload for private key
    document.getElementById('file-key-upload')?.addEventListener('change', (e) => this.handleKeyFileUpload(e));

    // Real-time Key Inspection & auto fingerprint detection
    const keyInput = document.getElementById('input-private-key');
    if (keyInput) {
      let debounceTimer = null;
      keyInput.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => this.triggerKeyInspection(), 300);
      });
      keyInput.addEventListener('blur', () => this.triggerKeyInspection());
    }

    // Apply auto-detected fingerprint buttons
    document.getElementById('btn-apply-detected-fp')?.addEventListener('click', () => this.applyDetectedFingerprint());
    document.getElementById('btn-autodetect-fp')?.addEventListener('click', () => this.applyDetectedFingerprint());

    // Custom region selector toggle
    document.getElementById('select-region')?.addEventListener('change', (e) => {
      const customInput = document.getElementById('input-custom-region');
      if (e.target.value === 'custom') {
        customInput?.classList.remove('hidden');
      } else {
        customInput?.classList.add('hidden');
      }
    });

    // Step 1: Test & Authenticate
    document.getElementById('btn-test-auth')?.addEventListener('click', () => this.handleTestAuth());

    // Step 2: Save Credentials
    document.getElementById('btn-save-auth')?.addEventListener('click', () => this.handleSaveAuth());
    document.getElementById('btn-force-save-auth')?.addEventListener('click', () => this.handleSaveAuth());

    // Edit Credentials
    document.getElementById('btn-edit-credentials')?.addEventListener('click', () => {
      document.getElementById('saved-profile-card')?.classList.add('hidden');
      document.getElementById('credentials-form-container')?.classList.remove('hidden');
      document.getElementById('btn-test-auth')?.classList.remove('hidden');
      document.getElementById('btn-save-auth')?.classList.add('hidden');
      document.getElementById('btn-force-save-auth')?.classList.add('hidden');
    });

    // Remove Credentials
    document.getElementById('btn-remove-credentials')?.addEventListener('click', () => this.handleRemoveAuth());

    // Scan Tenancy Network Button
    document.getElementById('btn-refresh-scan')?.addEventListener('click', () => this.triggerNetworkDiscovery());

    // Graphic Visual Compartment Dropdown Toggle
    const compBtn = document.getElementById('btn-compartment-dropdown');
    const compMenu = document.getElementById('compartment-dropdown-menu');
    const compChevron = document.getElementById('compartment-dropdown-chevron');

    compBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = compMenu?.classList.contains('hidden');
      if (isHidden) {
        compMenu?.classList.remove('hidden');
        compChevron?.classList.add('rotate-180');
        document.getElementById('input-search-compartment')?.focus();
      } else {
        compMenu?.classList.add('hidden');
        compChevron?.classList.remove('rotate-180');
      }
    });

    // Close compartment dropdown on click outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#compartment-dropdown-wrapper')) {
        compMenu?.classList.add('hidden');
        compChevron?.classList.remove('rotate-180');
      }
    });

    // Filter compartment search
    document.getElementById('input-search-compartment')?.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      document.querySelectorAll('.compartment-item').forEach(item => {
        const text = item.getAttribute('data-name')?.toLowerCase() || '';
        item.style.display = text.includes(q) ? 'flex' : 'none';
      });
    });

    // Quick Search Input (live highlight + auto-center on 100% match or Enter)
    const searchEl = document.getElementById('canvas-search');
    searchEl?.addEventListener('input', (e) => {
      this.handleSearch(e.target.value.toLowerCase().trim(), false);
    });
    searchEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.handleSearch(e.target.value.toLowerCase().trim(), true);
      }
    });

    // Close Inspector Drawer
    document.getElementById('btn-close-inspector')?.addEventListener('click', () => {
      document.getElementById('inspector-drawer')?.classList.add('translate-x-full');
    });

    // Global Escape Key Handler: dismisses hover card, drawer, modals, popovers immediately (Capture Phase)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'Esc') {
        if (window.hoverInspector) {
          window.hoverInspector.hideCard();
          window.hoverInspector.cancelHover();
        }
        document.getElementById('inspector-drawer')?.classList.add('translate-x-full');
        document.getElementById('settings-modal')?.classList.add('hidden');
        document.getElementById('flow-tracer-modal')?.classList.add('hidden');
        document.getElementById('scan-progress-modal')?.classList.add('hidden');
        document.getElementById('compartment-dropdown-menu')?.classList.add('hidden');
        document.getElementById('rule-inspector-modal')?.classList.add('hidden');
        if (this.visualizer) {
          this.visualizer.clearTrafficChain();
        }
      }
    }, true);
  }

  // ==================== KEY INSPECTION & AUTO FINGERPRINT ====================
  async triggerKeyInspection() {
    const rawKey = document.getElementById('input-private-key')?.value.trim();
    const passphrase = document.getElementById('input-passphrase')?.value.trim() || null;
    const box = document.getElementById('key-inspection-box');
    const textEl = document.getElementById('key-inspection-text');
    const autoBtn = document.getElementById('btn-autodetect-fp');

    if (!rawKey) {
      box?.classList.add('hidden');
      autoBtn?.classList.add('hidden');
      return;
    }

    try {
      const res = await API.inspectKey(rawKey, passphrase);
      if (res && res.valid && res.fingerprint) {
        this.lastDetectedFingerprint = res.fingerprint;
        box.className = 'mt-1.5 p-2 rounded-lg text-xs flex items-center justify-between bg-emerald-50 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800';
        textEl.innerHTML = `<span>✓ Valid Private Key. Fingerprint: <strong>${res.fingerprint}</strong></span>`;
        box.classList.remove('hidden');
        autoBtn?.classList.remove('hidden');

        const currentFp = document.getElementById('input-fingerprint')?.value.trim();
        if (!currentFp || currentFp.toLowerCase() !== res.fingerprint.toLowerCase()) {
          const hint = document.getElementById('fp-helper-hint');
          if (hint) {
            hint.innerHTML = `<span class="text-amber-500 font-semibold cursor-pointer underline" onclick="window.app.applyDetectedFingerprint()">Click to set Key's Fingerprint: ${res.fingerprint}</span>`;
          }
        }
      } else {
        box.className = 'mt-1.5 p-2 rounded-lg text-xs flex items-center justify-between bg-amber-50 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-300 dark:border-amber-800';
        textEl.innerText = res.error || 'Private key format invalid';
        box.classList.remove('hidden');
      }
    } catch (e) {
      console.warn('Key inspection error:', e);
    }
  }

  applyDetectedFingerprint() {
    if (this.lastDetectedFingerprint) {
      const fpInput = document.getElementById('input-fingerprint');
      if (fpInput) {
        fpInput.value = this.lastDetectedFingerprint;
        const hint = document.getElementById('fp-helper-hint');
        if (hint) {
          hint.innerHTML = `<span class="text-emerald-500 font-semibold">✓ Fingerprint set from Private Key (16 pairs)</span>`;
        }
      }
    }
  }

  handleKeyFileUpload(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const keyVal = event.target.result;
      document.getElementById('input-private-key').value = keyVal;
      this.triggerKeyInspection();
    };
    reader.readAsText(file);
  }

  // ==================== INITIAL STATE & CROSS-BROWSER SYNC ====================
  async loadInitialState() {
    try {
      // Load consolidated state from local store DB (works identically in Chrome, Edge, Firefox)
      const state = await API.getState();
      this.lastStateVersion = state.state_version || 1;
      this.activeCompartmentId = state.active_compartment || 'ALL';

      // 1. Sync Theme from DB and localStorage
      const localTheme = localStorage.getItem('oci_theme');
      const activeTheme = localTheme || state.theme || 'light';
      this.setTheme(activeTheme, localTheme && localTheme !== state.theme);

      // 2. Sync Auth Status
      this.updateAuthStatusUI(state.auth);

      // 3. Sync Topology & Node Positions (Merged from DB and localStorage)
      if (state.auth && state.auth.is_authenticated) {
        let topo = state.topology;
        if (!topo && state.has_topology) {
          const cached = await API.getCachedTopology();
          if (cached && cached.data) topo = cached.data;
        }

        let localPositions = {};
        try {
          localPositions = JSON.parse(localStorage.getItem('oci_node_positions') || '{}');
        } catch (e) {}
        const mergedPositions = Object.assign({}, state.node_positions || {}, localPositions);

        if (topo) {
          this.applyTopologyData(topo, state.active_compartment || 'ALL', mergedPositions);
        } else {
          this.triggerNetworkDiscovery();
        }
      } else {
        this.showEmptyState();
      }

      // 4. Start Background Cross-Browser Polling (auto-syncs changes from Chrome to Edge)
      this.startCrossBrowserSync();

    } catch (err) {
      console.error('Failed to load initial state from DB:', err);
      this.showEmptyState();
    } finally {
      document.getElementById('scan-loading')?.classList.add('hidden');
    }
  }

  startCrossBrowserSync() {
    if (this._syncInterval) clearInterval(this._syncInterval);
    this._syncInterval = setInterval(async () => {
      // Don't sync while user is actively dragging or modal is open
      if (this.visualizer && this.visualizer.draggedElement) return;
      if (!document.getElementById('scan-progress-modal')?.classList.contains('hidden')) return;

      try {
        const s = await API.getState();
        if (s.state_version && s.state_version !== this.lastStateVersion) {
          this.lastStateVersion = s.state_version;

          // Sync theme if changed in another tab/browser
          const currentIsDark = document.documentElement.classList.contains('dark');
          if (s.theme && ((s.theme === 'dark') !== currentIsDark)) {
            this.setTheme(s.theme, false);
          }

          // Sync active compartment if changed in another tab/browser
          if (s.active_compartment && s.active_compartment !== this.activeCompartmentId) {
            this.activeCompartmentId = s.active_compartment;
            const label = s.active_compartment === 'ALL' ? 'All Compartments' : s.active_compartment;
            this.selectCompartment(s.active_compartment, label, false);
          }

          // Sync dragged node positions if updated in another tab/browser
          if (s.node_positions && this.visualizer) {
            this.visualizer.setCustomPositions(s.node_positions);
          }

          // Sync topology if new scan finished
          if (s.topology && (!this.latestTopology || s.auth?.last_scanned !== this.lastScannedTimestamp)) {
            this.lastScannedTimestamp = s.auth?.last_scanned;
            this.applyTopologyData(s.topology, s.active_compartment || 'ALL', s.node_positions);
          }
        }
      } catch (e) {
        // silent background sync catch
      }
    }, 2000);
  }

  updateAuthStatusUI(authStatus) {
    this.currentAuth = authStatus;
    const dot = document.getElementById('header-status-dot');
    const text = document.getElementById('header-status-text');
    const pill = document.getElementById('settings-status-pill');

    if (authStatus && authStatus.is_authenticated) {
      dot.className = 'w-2 h-2 rounded-full bg-emerald-500 inline-block shadow-sm shadow-emerald-500/80';
      text.innerText = `Connected: ${authStatus.tenancy_name} (${authStatus.region})`;
      pill.className = 'w-2 h-2 rounded-full bg-emerald-500';

      document.getElementById('profile-tenancy-name').innerText = authStatus.tenancy_name || '-';
      document.getElementById('profile-tenancy-ocid').innerText = authStatus.tenancy_ocid || '-';
      document.getElementById('profile-username').innerText = authStatus.username || '-';
      document.getElementById('profile-user-ocid').innerText = authStatus.user_ocid || '-';
      document.getElementById('profile-region').innerText = authStatus.region || '-';
      document.getElementById('profile-last-scanned').innerText = authStatus.last_scanned || 'Just now';

      document.getElementById('saved-profile-card')?.classList.remove('hidden');
      document.getElementById('credentials-form-container')?.classList.add('hidden');
      document.getElementById('btn-test-auth')?.classList.add('hidden');
      document.getElementById('btn-save-auth')?.classList.add('hidden');
      document.getElementById('btn-force-save-auth')?.classList.add('hidden');

      document.getElementById('main-controls-bar')?.classList.remove('hidden');
      document.getElementById('empty-state')?.classList.add('hidden');
    } else {
      dot.className = 'w-2 h-2 rounded-full bg-slate-400 inline-block';
      text.innerText = 'Not Connected';
      pill.className = 'w-2 h-2 rounded-full bg-slate-400';

      document.getElementById('saved-profile-card')?.classList.add('hidden');
      document.getElementById('credentials-form-container')?.classList.remove('hidden');
      document.getElementById('btn-test-auth')?.classList.remove('hidden');
      document.getElementById('btn-save-auth')?.classList.add('hidden');
      document.getElementById('btn-force-save-auth')?.classList.add('hidden');

      document.getElementById('main-controls-bar')?.classList.add('hidden');
      this.showEmptyState();
    }
  }

  showEmptyState() {
    document.getElementById('empty-state')?.classList.remove('hidden');
    const viz = this.getVisualizer();
    if (viz) {
      if (viz.grid) viz.grid.innerHTML = '';
      if (viz.svg) viz.svg.innerHTML = '';
    }
  }

  openSettingsModal() {
    document.getElementById('settings-modal')?.classList.remove('hidden');
    document.getElementById('auth-alert')?.classList.add('hidden');
    document.getElementById('btn-force-save-auth')?.classList.add('hidden');
  }

  closeSettingsModal() {
    document.getElementById('settings-modal')?.classList.add('hidden');
  }

  getFormData() {
    const regionSelect = document.getElementById('select-region').value;
    const customRegion = document.getElementById('input-custom-region').value.trim();
    const region = regionSelect === 'custom' ? customRegion : regionSelect;

    let privKey = document.getElementById('input-private-key').value.trim();
    if (privKey.includes('-----END')) {
      const idx = privKey.indexOf('-----END');
      const endLineIdx = privKey.indexOf('\n', idx);
      if (endLineIdx !== -1) {
        privKey = privKey.substring(0, endLineIdx).trim();
      }
    }

    return {
      tenancy_ocid: document.getElementById('input-tenancy-ocid').value.trim(),
      user_ocid: document.getElementById('input-user-ocid').value.trim(),
      fingerprint: document.getElementById('input-fingerprint').value.trim(),
      region: region,
      private_key: privKey,
      passphrase: document.getElementById('input-passphrase').value.trim() || null
    };
  }

  async handleTestAuth() {
    const creds = this.getFormData();
    const alertBox = document.getElementById('auth-alert');
    const alertMsg = document.getElementById('auth-alert-message');
    const alertIcon = document.getElementById('auth-alert-icon');
    const testBtn = document.getElementById('btn-test-auth');
    const saveBtn = document.getElementById('btn-save-auth');
    const forceSaveBtn = document.getElementById('btn-force-save-auth');

    if (!creds.tenancy_ocid || !creds.user_ocid || !creds.fingerprint || !creds.private_key || !creds.region) {
      alertBox.className = 'p-3.5 rounded-xl text-xs flex items-start gap-2.5 bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400 border border-red-200 dark:border-red-900';
      alertIcon.innerHTML = '<i data-lucide="alert-circle" class="w-4 h-4 text-red-500"></i>';
      alertMsg.innerText = 'Please complete all required fields (Tenancy OCID, User OCID, Fingerprint, Region, and Private Key).';
      alertBox.classList.remove('hidden');
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    try {
      testBtn.disabled = true;
      testBtn.innerHTML = `<div class="w-4 h-4 border-2 border-white border-t-transparent animate-spin rounded-full"></div><span>Authenticating with OCI...</span>`;
      alertBox.classList.add('hidden');
      forceSaveBtn.classList.add('hidden');

      const result = await API.testAuth(creds);
      this.testedAuthResult = result;

      alertBox.className = 'p-3.5 rounded-xl text-xs flex items-start gap-2.5 bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800';
      alertIcon.innerHTML = '<i data-lucide="check-circle" class="w-4 h-4 text-emerald-500"></i>';
      alertMsg.innerHTML = `
        <strong>Authentication Succeeded!</strong><br/>
        Tenancy: <strong>${result.tenancy_name}</strong> | User: <strong>${result.username}</strong><br/>
        Verified via: <strong>${result.verified_service || 'OCI Regional API'}</strong><br/>
        Click <strong>Save Credentials</strong> below to proceed.
      `;
      alertBox.classList.remove('hidden');
      saveBtn.classList.remove('hidden');
      forceSaveBtn.classList.add('hidden');
    } catch (err) {
      alertBox.className = 'p-3.5 rounded-xl text-xs flex items-start gap-2.5 bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400 border border-red-200 dark:border-red-900';
      alertIcon.innerHTML = '<i data-lucide="x-circle" class="w-4 h-4 text-red-500 shrink-0"></i>';
      alertMsg.innerText = err.message || 'Authentication failed. Please verify your OCIDs, fingerprint, and private key.';
      alertBox.classList.remove('hidden');
      saveBtn.classList.add('hidden');
      forceSaveBtn.classList.remove('hidden');
    } finally {
      testBtn.disabled = false;
      testBtn.innerHTML = `<i data-lucide="fingerprint" class="w-4 h-4"></i><span>Test & Authenticate</span>`;
      if (window.lucide) window.lucide.createIcons();
    }
  }

  async handleSaveAuth() {
    const creds = this.getFormData();
    const saveBtn = document.getElementById('btn-save-auth');
    const forceBtn = document.getElementById('btn-force-save-auth');

    try {
      if (saveBtn) saveBtn.disabled = true;
      if (forceBtn) forceBtn.disabled = true;

      await API.saveAuth(creds);

      const status = await API.getAuthStatus();
      this.updateAuthStatusUI(status);
      this.closeSettingsModal();

      this.triggerNetworkDiscovery();
    } catch (err) {
      alert(`Failed to save: ${err.message}`);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      if (forceBtn) forceBtn.disabled = false;
      if (window.lucide) window.lucide.createIcons();
    }
  }

  async handleRemoveAuth() {
    if (!confirm('Are you sure you want to remove saved OCI credentials and cached network scan?')) return;
    try {
      await API.removeAuth();
      this.latestTopology = null;
      this.updateAuthStatusUI({ is_authenticated: false });
    } catch (err) {
      alert(`Failed to remove: ${err.message}`);
    }
  }

  // ==================== DISCOVERY & VISUALIZATION ====================
  async triggerNetworkDiscovery() {
    const modal = document.getElementById('scan-progress-modal');
    const bar = document.getElementById('scan-progress-bar-fill');
    const pctLabel = document.getElementById('scan-percent-label');
    const stageLabel = document.getElementById('scan-stage-label');
    const liveLog = document.getElementById('scan-live-log');
    const spinner = document.getElementById('scan-log-spinner');

    const countComp = document.getElementById('scan-count-compartments');
    const countVcn = document.getElementById('scan-count-vcns');
    const countSub = document.getElementById('scan-count-subnets');
    const countGw = document.getElementById('scan-count-gateways');
    const countInst = document.getElementById('scan-count-instances');

    if (modal) modal.classList.remove('hidden');
    if (bar) bar.style.width = '5%';
    if (pctLabel) pctLabel.innerText = '5%';
    if (stageLabel) stageLabel.innerText = 'Initializing OCI connection...';
    if (liveLog) liveLog.innerText = 'Connecting to Oracle Cloud API endpoints...';
    if (spinner) spinner.classList.remove('hidden');

    let progressTimer = setInterval(async () => {
      try {
        const prog = await API.getScanProgress();
        if (prog) {
          const p = Math.min(Math.max(prog.percent || 5, 5), 100);
          if (bar) bar.style.width = `${p}%`;
          if (pctLabel) pctLabel.innerText = `${p}%`;
          if (stageLabel && prog.stage) stageLabel.innerText = prog.stage;
          if (liveLog && prog.details) liveLog.innerText = prog.details;

          const counts = prog.counts || {};
          if (countComp) countComp.innerText = counts.compartments || 0;
          if (countVcn) countVcn.innerText = counts.vcns || 0;
          if (countSub) countSub.innerText = counts.subnets || 0;
          if (countGw) countGw.innerText = counts.gateways || 0;
          if (countInst) countInst.innerText = counts.instances || 0;
        }
      } catch (e) {
        // progress polling error ignored
      }
    }, 250);

    try {
      const response = await API.discoverNetwork();
      clearInterval(progressTimer);

      if (response && response.data) {
        // Calculate true live totals from live OCI topology response
        const liveComps = response.data.compartments || [];
        let totalComp = liveComps.length;
        let totalVcns = 0;
        let totalSubnets = 0;
        let totalGateways = 0;
        let totalInstances = 0;

        liveComps.forEach(c => {
          (c.vcns || []).forEach(v => {
            totalVcns++;
            totalSubnets += (v.subnets || []).length;
            totalGateways += (v.gateways || []).length;
            (v.subnets || []).forEach(s => {
              totalInstances += (s.resources || []).length;
            });
          });
        });

        if (countComp) countComp.innerText = totalComp;
        if (countVcn) countVcn.innerText = totalVcns;
        if (countSub) countSub.innerText = totalSubnets;
        if (countGw) countGw.innerText = totalGateways;
        if (countInst) countInst.innerText = totalInstances;

        if (bar) bar.style.width = '100%';
        if (pctLabel) pctLabel.innerText = '100%';
        if (stageLabel) stageLabel.innerText = '✓ Tenancy Discovery Complete!';
        if (liveLog) liveLog.innerText = `Discovered ${totalComp} Compartments, ${totalVcns} VCNs, ${totalSubnets} Subnets, ${totalGateways} Gateways, ${totalInstances} Compute Instances.`;
        if (spinner) spinner.classList.add('hidden');

        await new Promise(r => setTimeout(r, 650));
        modal?.classList.add('hidden');
        this.applyTopologyData(response.data);
      }
    } catch (err) {
      clearInterval(progressTimer);
      modal?.classList.add('hidden');
      alert(`Discovery failed: ${err.message}`);
    }
  }

  applyTopologyData(topology, activeCompartment = 'ALL', nodePositions = null) {
    if (!topology) return;
    this.latestTopology = topology;
    this.activeCompartmentId = activeCompartment;
    document.getElementById('empty-state')?.classList.add('hidden');
    document.getElementById('scan-loading')?.classList.add('hidden');

    this.renderCompartmentDropdownItems(topology);
    try {
      this.flowSimulator?.populateDropdowns(topology);
    } catch (e) {
      console.warn('FlowSimulator populateDropdowns warning:', e);
    }

    const viz = this.getVisualizer();
    if (viz) {
      viz.renderTopology(topology, activeCompartment);
      if (nodePositions) {
        viz.setCustomPositions(nodePositions);
      }
    } else {
      console.warn('Visualizer instance not available to render topology.');
    }
  }

  renderCompartmentDropdownItems(topology) {
    const container = document.getElementById('compartment-dropdown-items');
    if (!container) return;
    container.innerHTML = '';

    const compartments = topology.compartments || [];
    let totalVcns = 0;
    let totalSubnets = 0;
    let totalInstances = 0;

    compartments.forEach(c => {
      totalVcns += (c.vcns || []).length;
      totalSubnets += (c.total_subnets || 0);
      totalInstances += (c.total_resources || 0);
    });

    // Option 1: All Compartments Overview
    const allItem = document.createElement('div');
    allItem.className = 'compartment-item flex items-center justify-between p-3 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 cursor-pointer transition group select-none bg-slate-50 dark:bg-slate-900/60 font-normal border border-slate-300 dark:border-slate-700';
    allItem.setAttribute('data-id', 'ALL');
    allItem.setAttribute('data-name', 'All Compartments');
    allItem.innerHTML = `
      <div class="flex items-center gap-3 truncate">
        <div class="w-8 h-8 rounded-lg bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center font-normal shrink-0 border border-red-500/40">
          <i data-lucide="cloud" class="w-4.5 h-4.5"></i>
        </div>
        <div class="truncate">
          <div class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">All Compartments</div>
          <div class="text-xs font-medium text-slate-700 dark:text-slate-300">Entire Tenancy Overview</div>
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <span class="px-2.5 py-1 rounded-md bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-100 border border-sky-400 dark:border-sky-600 text-xs font-semibold">${totalVcns} VCN${totalVcns !== 1 ? 's' : ''}</span>
        <span class="px-2.5 py-1 rounded-md bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-100 border border-violet-400 dark:border-violet-600 text-xs font-semibold">${totalInstances} VMs</span>
      </div>
    `;

    allItem.addEventListener('click', () => {
      this.selectCompartment('ALL', 'All Compartments');
    });
    container.appendChild(allItem);

    // Individual Compartments
    compartments.forEach(comp => {
      const isRoot = !comp.parent_id || comp.name.toLowerCase().includes('root');
      const vcnCount = (comp.vcns || []).length;
      const resCount = comp.total_resources || 0;

      const item = document.createElement('div');
      item.className = 'compartment-item flex items-center justify-between p-3 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 cursor-pointer transition group select-none font-normal border border-transparent hover:border-slate-300 dark:hover:border-slate-700';
      item.setAttribute('data-id', comp.id);
      item.setAttribute('data-name', comp.name);

      item.innerHTML = `
        <div class="flex items-center gap-3 truncate">
          <div class="w-8 h-8 rounded-lg ${isRoot ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/40' : 'bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700'} flex items-center justify-center font-normal shrink-0">
            <i data-lucide="${isRoot ? 'shield' : 'folder'}" class="w-4.5 h-4.5"></i>
          </div>
          <div class="truncate">
            <div class="font-semibold text-sm text-slate-950 dark:text-white truncate flex items-center gap-2">
              <span class="truncate">${comp.name}</span>
              ${isRoot ? '<span class="text-xs uppercase px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200 font-semibold border border-amber-400 dark:border-amber-600">Root</span>' : ''}
            </div>
            <div class="text-xs font-medium ${isRoot ? 'text-amber-800 dark:text-amber-300' : 'text-slate-700 dark:text-slate-300'} truncate">
              ${isRoot ? 'Tenancy Root Compartment' : 'Active OCI Compartment'}
            </div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="px-2.5 py-1 rounded-md bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-100 border border-sky-400 dark:border-sky-600 text-xs font-semibold">${vcnCount} VCN${vcnCount !== 1 ? 's' : ''}</span>
          ${resCount > 0 ? `<span class="px-2.5 py-1 rounded-md bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-100 border border-violet-400 dark:border-violet-600 text-xs font-semibold">${resCount} VMs</span>` : ''}
        </div>
      `;

      item.addEventListener('click', () => {
        this.selectCompartment(comp.id, comp.name);
      });
      container.appendChild(item);
    });

    if (window.lucide) window.lucide.createIcons();
  }


  selectCompartment(compId, compName, persistToDb = true) {
    this.activeCompartmentId = compId;
    const label = document.getElementById('selected-compartment-label');
    if (label) label.innerText = compName;

    const compMenu = document.getElementById('compartment-dropdown-menu');
    const compChevron = document.getElementById('compartment-dropdown-chevron');
    compMenu?.classList.add('hidden');
    compChevron?.classList.remove('rotate-180');

    document.querySelectorAll('.compartment-item').forEach(el => {
      if (el.getAttribute('data-id') === compId) {
        el.classList.add('bg-slate-100', 'dark:bg-slate-800/80');
      } else {
        el.classList.remove('bg-slate-100', 'dark:bg-slate-800/80');
      }
    });

    if (this.latestTopology) {
      this.getVisualizer()?.renderTopology(this.latestTopology, compId);
    }

    if (persistToDb && window.API) {
      API.saveState({ active_compartment: compId }).catch(e => console.warn('Compartment save warning:', e));
    }
  }

  handleSearch(query, forceCenter = false) {
    const allCards = document.querySelectorAll('.resource-card, [id^="subnet-"], .gateway-node, [id^="vcn-"], [id^="drg-hub-"]');
    const clearClasses = ['node-selected', 'search-match-exact', 'search-match-partial', 'ring-4', 'ring-emerald-500', 'ring-amber-400', 'shadow-2xl'];

    allCards.forEach(c => {
      c.style.opacity = '1';
      c.classList.remove(...clearClasses);
    });

    if (!query) return;

    const exactEls = new Set();
    const partialEls = new Set();

    // 1. Check structured topology data for 100% exact IP / CIDR / Name matches vs partial matches
    if (this.latestTopology && this.latestTopology.compartments) {
      this.latestTopology.compartments.forEach(comp => {
        (comp.drgs || []).forEach(drg => {
          const el = document.getElementById(`drg-hub-${drg.id}`);
          if (!el) return;
          const name = (drg.display_name || '').toLowerCase();
          if (name === query) exactEls.add(el);
          else if (name.includes(query)) partialEls.add(el);
        });

        (comp.vcns || []).forEach(vcn => {
          const vcnEl = document.getElementById(`vcn-${vcn.id}`);
          const vcnName = (vcn.display_name || '').toLowerCase();
          const vcnCidr = (vcn.cidr_block || '').toLowerCase();
          if (vcnEl) {
            if (vcnName === query || vcnCidr === query) exactEls.add(vcnEl);
            else if (vcnName.includes(query) || vcnCidr.includes(query)) partialEls.add(vcnEl);
          }

          (vcn.gateways || []).forEach(gw => {
            const gwEl = document.getElementById(`gw-${gw.id}`);
            if (!gwEl) return;
            const gName = (gw.display_name || '').toLowerCase();
            const gNatIp = (gw.nat_ip || '').toLowerCase();
            if (gName === query || (gNatIp && gNatIp === query)) exactEls.add(gwEl);
            else if (gName.includes(query) || (gNatIp && gNatIp.includes(query))) partialEls.add(gwEl);
          });

          (vcn.subnets || []).forEach(sub => {
            const subEl = document.getElementById(`subnet-${sub.id}`);
            const subName = (sub.display_name || '').toLowerCase();
            const subCidr = (sub.cidr_block || '').toLowerCase();
            if (subEl) {
              if (subName === query || subCidr === query) exactEls.add(subEl);
              else if (subName.includes(query) || subCidr.includes(query)) partialEls.add(subEl);
            }

            (sub.resources || []).forEach(res => {
              const resEl = document.getElementById(`res-${res.id}`);
              if (!resEl) return;
              const rName = (res.name || '').toLowerCase();
              const privs = (res.private_ips || []).map(ip => ip.toLowerCase());
              const pubs = (res.public_ips || []).map(ip => ip.toLowerCase());

              if (rName === query || privs.includes(query) || pubs.includes(query)) {
                exactEls.add(resEl);
              } else if (
                rName.includes(query) ||
                privs.some(ip => ip.includes(query)) ||
                pubs.some(ip => ip.includes(query)) ||
                (res.shape || '').toLowerCase().includes(query)
              ) {
                partialEls.add(resEl);
              }
            });
          });
        });
      });
    }

    // 2. Fallback DOM text scan for any element not already classified
    allCards.forEach(c => {
      if (exactEls.has(c) || partialEls.has(c)) return;
      const text = (c.innerText || '').toLowerCase();
      if (text.includes(query)) {
        partialEls.add(c);
      }
    });

    const hasExact = exactEls.size > 0;
    const hasAnyMatch = hasExact || partialEls.size > 0;
    if (!hasAnyMatch) return;

    // 3. Apply highlights and keep parent containers (VCN / Subnet) full opacity
    allCards.forEach(c => {
      if (exactEls.has(c)) {
        c.style.opacity = '1';
        c.classList.add('search-match-exact', 'ring-4', 'ring-emerald-500', 'shadow-2xl');
      } else if (partialEls.has(c)) {
        c.style.opacity = '1';
        c.classList.add('search-match-partial', 'ring-4', 'ring-amber-400', 'shadow-2xl');
      } else {
        c.style.opacity = '0.35';
      }
    });

    // Ensure ancestors of matched elements remain at opacity 1
    [...exactEls, ...partialEls].forEach(el => {
      const parentSub = el.closest('[id^="subnet-"]');
      const parentVcn = el.closest('[id^="vcn-"]');
      if (parentSub) parentSub.style.opacity = '1';
      if (parentVcn) parentVcn.style.opacity = '1';
    });

    // 4. Center canvas directly on 100% match (or on first partial match when Enter is pressed)
    if (this.visualizer) {
      if (hasExact) {
        const primaryExact = Array.from(exactEls)[0];
        this.visualizer.centerOnElement(primaryExact, Math.max(this.visualizer.scale, 0.9));
      } else if (forceCenter && partialEls.size > 0) {
        // Prefer deepest child (VM > Gateway > Subnet > VCN)
        const partialsArr = Array.from(partialEls);
        const preferred = partialsArr.find(e => e.classList.contains('resource-card'))
          || partialsArr.find(e => e.classList.contains('gateway-node'))
          || partialsArr.find(e => e.id && e.id.startsWith('subnet-'))
          || partialsArr[0];
        this.visualizer.centerOnElement(preferred, Math.max(this.visualizer.scale, 0.85));
      }
    }
  }

  // ==================== INSPECTOR DRAWER ====================
  inspectEntity(type, id) {
    const drawer = document.getElementById('inspector-drawer');
    const titleEl = document.getElementById('inspector-title');
    const typeEl = document.getElementById('inspector-type');
    const bodyEl = document.getElementById('inspector-body');
    if (!drawer || !this.latestTopology) return;

    drawer.classList.remove('translate-x-full');
    bodyEl.innerHTML = '';

    // 1. SUBNET INSPECTION
    if (type === 'subnet') {
      let foundSub = null;
      let parentVcn = null;
      this.latestTopology.compartments.forEach(c => {
        c.vcns.forEach(v => {
          v.subnets.forEach(s => {
            if (s.id === id) {
              foundSub = s;
              parentVcn = v;
            }
          });
        });
      });

      if (foundSub) {
        titleEl.innerText = foundSub.display_name;
        typeEl.innerText = `${foundSub.prohibit_public_ip_on_vnic ? 'Private' : 'Public'} Subnet`;
        
        let rulesHtml = '';
        if (foundSub.route_table && foundSub.route_table.rules) {
          rulesHtml = foundSub.route_table.rules.map(r => `
            <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-2 font-mono">
              <div class="flex justify-between text-xs font-bold">
                <span class="text-emerald-600 dark:text-emerald-400">${r.destination}</span>
                <span class="text-slate-400 font-normal">${r.destination_type || r.target_type || 'CIDR'}</span>
              </div>
              <div class="text-[11px] text-slate-500 truncate mt-1">Target Entity: ${r.network_entity_id}</div>
            </div>
          `).join('');
        } else {
          rulesHtml = '<div class="text-slate-400 italic">Default system routing</div>';
        }

        let slHtml = '';
        if (foundSub.security_lists && foundSub.security_lists.length > 0) {
          slHtml = foundSub.security_lists.map(sl => `
            <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-2">
              <div class="font-bold text-xs text-emerald-600 dark:text-emerald-400 mb-1">${sl.display_name}</div>
              <div class="text-[11px] text-slate-400 font-mono">Ingress: ${sl.ingress_count || (sl.ingress_rules || []).length} rules | Egress: ${sl.egress_count || (sl.egress_rules || []).length} rules</div>
            </div>
          `).join('');
        }

        bodyEl.innerHTML = `
          <div class="space-y-4">
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">CIDR Block</span>
              <span class="font-mono font-bold text-base text-slate-800 dark:text-slate-100">${foundSub.cidr_block}</span>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Parent VCN</span>
              <span class="text-slate-700 dark:text-slate-300 font-medium">${parentVcn.display_name} (${parentVcn.cidr_block})</span>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Route Table: ${foundSub.route_table ? foundSub.route_table.display_name : 'Default'}</span>
              <div class="mt-1.5">${rulesHtml}</div>
            </div>
            ${slHtml ? `
              <div>
                <span class="text-slate-400 font-semibold block uppercase text-[10px]">Attached Security Lists</span>
                <div class="mt-1.5">${slHtml}</div>
              </div>
            ` : ''}
          </div>
        `;
      }
    } 
    // 2. VCN INSPECTION
    else if (type === 'vcn') {
      let foundVcn = null;
      let parentComp = null;
      this.latestTopology.compartments.forEach(c => {
        c.vcns.forEach(v => {
          if (v.id === id) {
            foundVcn = v;
            parentComp = c;
          }
        });
      });
      if (foundVcn) {
        titleEl.innerText = foundVcn.display_name;
        typeEl.innerText = 'Virtual Cloud Network (VCN)';

        const gwList = (foundVcn.gateways || []).map(g => `
          <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-1.5 text-xs">
            <span class="font-bold text-slate-800 dark:text-slate-200">${g.display_name}</span>
            <span class="text-[10px] text-slate-400 block font-mono">Type: ${g.gateway_type} ${g.nat_ip ? '| NAT IP: ' + g.nat_ip : ''} ${g.peering_status ? '| Peering: ' + g.peering_status : ''}</span>
          </div>
        `).join('') || '<div class="text-slate-400 italic text-xs">No gateways attached</div>';

        const rtList = (foundVcn.route_tables || []).map(rt => `
          <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-1.5 text-xs">
            <span class="font-bold text-amber-600 dark:text-amber-400">${rt.display_name}</span>
            <span class="text-[10px] text-slate-400 block font-mono">${(rt.rules || []).length} routing rules configured</span>
          </div>
        `).join('') || '<div class="text-slate-400 italic text-xs">Default route table</div>';

        const slList = (foundVcn.security_lists || []).map(sl => `
          <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-1.5 text-xs">
            <span class="font-bold text-emerald-600 dark:text-emerald-400">${sl.display_name}</span>
            <span class="text-[10px] text-slate-400 block font-mono">${(sl.ingress_rules || []).length} ingress / ${(sl.egress_rules || []).length} egress rules</span>
          </div>
        `).join('') || '<div class="text-slate-400 italic text-xs">Default security list</div>';

        bodyEl.innerHTML = `
          <div class="space-y-4">
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Primary IPv4 CIDR</span>
              <span class="font-mono font-bold text-base text-sky-500">${foundVcn.cidr_block}</span>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Compartment</span>
              <span class="text-slate-700 dark:text-slate-300 font-medium">${parentComp ? parentComp.name : 'Tenancy'}</span>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Gateways & Transit Attachments (${(foundVcn.gateways || []).length})</span>
              <div class="mt-1.5">${gwList}</div>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Route Tables (${(foundVcn.route_tables || []).length})</span>
              <div class="mt-1.5">${rtList}</div>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Security Lists (${(foundVcn.security_lists || []).length})</span>
              <div class="mt-1.5">${slList}</div>
            </div>
          </div>
        `;
      }
    } 
    // 3. RESOURCE INSPECTION (VM, DATABASE, ALB LOAD BALANCER)
    else if (type === 'resource') {
      let foundRes = null;
      let parentSub = null;
      let parentVcn = null;
      this.latestTopology.compartments.forEach(c => {
        c.vcns.forEach(v => {
          v.subnets.forEach(s => {
            (s.resources || []).forEach(r => {
              if (r.id === id) {
                foundRes = r;
                parentSub = s;
                parentVcn = v;
              }
            });
          });
        });
      });

      if (foundRes) {
        const isAlb = foundRes.kind === 'LOAD_BALANCER';
        titleEl.innerText = foundRes.name;
        typeEl.innerText = isAlb ? 'Application Load Balancer (ALB)' : `${foundRes.kind} Instance`;

        let albExtraHtml = '';
        if (isAlb) {
          const listeners = (foundRes.listeners || []).map(l => `
            <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-1.5 text-xs font-mono">
              <div class="flex justify-between font-bold text-sky-500">
                <span>${l.name}</span>
                <span>Port ${l.port} (${l.protocol})</span>
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5">Backend Set: ${l.default_backend_set_name}</div>
            </div>
          `).join('') || '<div class="text-slate-400 italic text-xs">No active listeners</div>';

          const backendSets = (foundRes.backend_sets || []).map(bs => {
            const hc = bs.health_checker || {};
            const backends = (bs.backends || []).map(b => `
              <div class="text-[11px] font-mono flex items-center justify-between text-slate-600 dark:text-slate-300 py-0.5">
                <span>${b.ip_address}:${b.port} (w:${b.weight || 1})</span>
                <span class="text-emerald-500 font-bold">HEALTHY</span>
              </div>
            `).join('') || '<div class="text-[10px] text-slate-400 italic">No backend servers configured</div>';

            return `
              <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-2">
                <div class="flex justify-between text-xs font-bold mb-1">
                  <span class="text-violet-500">${bs.name}</span>
                  <span class="text-slate-400 font-normal">[${bs.policy}]</span>
                </div>
                <div class="text-[10px] font-mono text-slate-400 mb-1.5">Health Check: ${hc.protocol || 'TCP'}:${hc.port || ''} ${hc.url_path || ''}</div>
                <div class="border-t border-slate-200 dark:border-slate-700/50 pt-1.5">${backends}</div>
              </div>
            `;
          }).join('') || '<div class="text-slate-400 italic text-xs">No backend sets</div>';

          albExtraHtml = `
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Active Listeners (${(foundRes.listeners || []).length})</span>
              <div class="mt-1.5">${listeners}</div>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Backend Sets & Health Checks (${(foundRes.backend_sets || []).length})</span>
              <div class="mt-1.5">${backendSets}</div>
            </div>
          `;
        }

        const vnic = foundRes.primary_vnic || {};
        const nsgs = (vnic.nsgs || []).map(n => `
          <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-1 text-xs">
            <span class="font-bold text-sky-500">${n.display_name}</span>
            <span class="text-[10px] text-slate-400 block">${(n.rules || []).length} rules</span>
          </div>
        `).join('');

        bodyEl.innerHTML = `
          <div class="space-y-4">
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Lifecycle State</span>
              <span class="inline-block px-2.5 py-0.5 rounded text-xs font-bold uppercase bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">${foundRes.state}</span>
            </div>
            ${foundRes.shape ? `<div><span class="text-slate-400 font-semibold block uppercase text-[10px]">Shape</span><span class="font-mono text-xs">${foundRes.shape}</span></div>` : ''}
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Private IP Address</span>
              <span class="font-mono font-bold text-emerald-600 dark:text-emerald-400">${(foundRes.private_ips || []).join(', ') || 'N/A'}</span>
            </div>
            ${(foundRes.public_ips || []).length > 0 ? `
              <div>
                <span class="text-slate-400 font-semibold block uppercase text-[10px]">Public / Floating IP Address</span>
                <span class="font-mono font-bold text-sky-500">${foundRes.public_ips.join(', ')}</span>
              </div>
            ` : ''}
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Parent Subnet & VCN</span>
              <span class="text-slate-700 dark:text-slate-300 font-medium">${parentSub ? parentSub.display_name : 'N/A'} [${parentVcn ? parentVcn.display_name : ''}]</span>
            </div>
            ${albExtraHtml}
            ${nsgs ? `<div><span class="text-slate-400 font-semibold block uppercase text-[10px]">Attached Network Security Groups (NSGs)</span><div class="mt-1.5">${nsgs}</div></div>` : ''}
          </div>
        `;
      }
    }
    // 4. GATEWAY INSPECTION
    else if (type === 'gateway') {
      let foundGw = null;
      let parentVcn = null;
      this.latestTopology.compartments.forEach(c => {
        c.vcns.forEach(v => {
          (v.gateways || []).forEach(g => {
            if (g.id === id) {
              foundGw = g;
              parentVcn = v;
            }
          });
        });
        (c.drgs || []).forEach(d => {
          if (d.id === id) foundGw = { ...d, gateway_type: 'drgs' };
        });
        (c.ipsec_connections || []).forEach(ip => {
          if (ip.id === id) foundGw = { ...ip, gateway_type: 'ipsec_connections' };
        });
        (c.fastconnect_circuits || []).forEach(fc => {
          if (fc.id === id) foundGw = { ...fc, gateway_type: 'fastconnect_circuits' };
        });
      });

      if (foundGw) {
        titleEl.innerText = foundGw.display_name;
        typeEl.innerText = `Gateway: ${foundGw.gateway_type}`;
        bodyEl.innerHTML = `
          <div class="space-y-4">
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Gateway Type</span>
              <span class="font-bold text-sm text-sky-500">${foundGw.gateway_type}</span>
            </div>
            ${foundGw.nat_ip ? `<div><span class="text-slate-400 font-semibold block uppercase text-[10px]">Public NAT IP</span><span class="font-mono font-bold text-cyan-400">${foundGw.nat_ip}</span></div>` : ''}
            ${foundGw.peering_status ? `<div><span class="text-slate-400 font-semibold block uppercase text-[10px]">Peering Status</span><span class="font-mono font-bold text-purple-400">${foundGw.peering_status}</span></div>` : ''}
            ${foundGw.bandwidth_shape_name ? `<div><span class="text-slate-400 font-semibold block uppercase text-[10px]">Bandwidth</span><span class="font-mono font-bold text-emerald-400">${foundGw.bandwidth_shape_name}</span></div>` : ''}
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Parent VCN</span>
              <span class="text-slate-700 dark:text-slate-300 font-medium">${parentVcn ? parentVcn.display_name : 'Tenancy Transit'}</span>
            </div>
          </div>
        `;
      }
    }
    // 5. ROUTE TABLE INSPECTION
    else if (type === 'route_table') {
      let foundRt = null;
      let parentVcn = null;
      this.latestTopology.compartments.forEach(c => {
        c.vcns.forEach(v => {
          (v.route_tables || []).forEach(rt => {
            if (rt.id === id) {
              foundRt = rt;
              parentVcn = v;
            }
          });
          v.subnets.forEach(s => {
            if (s.route_table && s.route_table.id === id) {
              foundRt = s.route_table;
              parentVcn = v;
            }
          });
        });
      });

      if (foundRt) {
        titleEl.innerText = foundRt.display_name;
        typeEl.innerText = 'Route Table';
        const rules = (foundRt.rules || []).map(r => `
          <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 mb-2 font-mono">
            <div class="flex justify-between text-xs font-bold">
              <span class="text-emerald-500">${r.destination}</span>
              <span class="text-sky-500 font-normal">${r.target_type || r.destination_type || 'CIDR'}</span>
            </div>
            <div class="text-[10px] text-slate-400 truncate mt-1">Route Type: ${r.target_type || r.destination_type || 'Default Route'}</div>
          </div>
        `).join('') || '<div class="text-slate-400 italic text-xs">No routing rules configured</div>';

        bodyEl.innerHTML = `
          <div class="space-y-4">
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Parent VCN</span>
              <span class="text-slate-700 dark:text-slate-300 font-medium">${parentVcn ? parentVcn.display_name : 'VCN'}</span>
            </div>
            <div>
              <span class="text-slate-400 font-semibold block uppercase text-[10px]">Routing Rules (${(foundRt.rules || []).length})</span>
              <div class="mt-1.5">${rules}</div>
            </div>
          </div>
        `;
      }
    }

    if (window.lucide) window.lucide.createIcons();
  }

  // ==================== BACKGROUND AUTO-SYNC (EVERY 20 MINS) ====================
  setupAutoSync() {
    this.autoSyncDurationMs = 20 * 60 * 1000;
    this.resetAutoSyncTimer();

    if (this.autoSyncTickInterval) clearInterval(this.autoSyncTickInterval);
    this.autoSyncTickInterval = setInterval(() => {
      this.tickAutoSync();
    }, 1000);
  }

  resetAutoSyncTimer() {
    this.autoSyncDurationMs = 20 * 60 * 1000;
    this.nextSyncTimestamp = Date.now() + this.autoSyncDurationMs;
    this.tickAutoSync();
  }

  tickAutoSync() {
    const badge = document.getElementById('auto-sync-badge');
    const labelEl = document.getElementById('auto-sync-label');
    const timeEl = document.getElementById('last-sync-time');
    if (badge) badge.classList.remove('hidden');

    if (!this.nextSyncTimestamp) {
      this.nextSyncTimestamp = Date.now() + 20 * 60 * 1000;
    }

    let remMs = this.nextSyncTimestamp - Date.now();
    if (remMs <= 0) {
      // Advance immediately to next 20 mins and trigger background sync
      this.nextSyncTimestamp = Date.now() + 20 * 60 * 1000;
      remMs = this.nextSyncTimestamp - Date.now();
      this.runBackgroundSync();
    }

    const totalSec = Math.max(0, Math.floor(remMs / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (labelEl) {
      labelEl.innerText = `Auto-sync: ${mins}m ${String(secs).padStart(2, '0')}s`;
    }
    if (timeEl) {
      const nextDate = new Date(this.nextSyncTimestamp);
      timeEl.innerText = `(Next: ${nextDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`;
    }
  }

  updateLastSyncBadge() {
    this.resetAutoSyncTimer();
  }

  async runBackgroundSync() {
    if (!this.currentAuth || !this.currentAuth.is_authenticated) return;
    try {
      console.log('[Auto-Sync] Running periodic 20-minute OCI background sync...');
      const targetRegion = this.currentAuth.region || 'ap-hyderabad-1';
      const scanRes = await API.triggerScan(targetRegion, 'ALL');
      
      if (scanRes && scanRes.data) {
        const oldInstances = this.countInstances(this.latestTopology);
        const newInstances = this.countInstances(scanRes.data);
        
        this.latestTopology = scanRes.data;
        this.resetAutoSyncTimer();
        
        // Render updated topology preserving user's pan/zoom and layout
        const activeComp = this.visualizer?.activeCompartmentId || 'ALL';
        this.visualizer?.renderTopology(this.latestTopology, activeComp);
        
        // Show status toast notification
        this.showToast(`Auto-sync complete: ${newInstances} compute instances synchronized with OCI (${new Date().toLocaleTimeString()}).`);
      }
    } catch (e) {
      console.warn('[Auto-Sync] Background sync notice:', e);
    }
  }

  countInstances(topo) {
    if (!topo || !topo.compartments) return 0;
    let count = 0;
    topo.compartments.forEach(c => {
      (c.vcns || []).forEach(v => {
        (v.subnets || []).forEach(s => {
          count += (s.resources || []).length;
        });
      });
    });
    return count;
  }

  showToast(msg) {
    let toast = document.getElementById('app-toast-notification');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'app-toast-notification';
      toast.className = 'fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-900/95 text-white border border-emerald-500/60 shadow-2xl text-xs font-normal flex items-center gap-2 transition-all transform translate-y-10 opacity-0';
      document.body.appendChild(toast);
    }
    toast.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0"></span><span>${msg}</span>`;
    toast.classList.remove('translate-y-10', 'opacity-0');
    setTimeout(() => {
      toast.classList.add('translate-y-10', 'opacity-0');
    }, 4500);
  }

  // ==================== INTERACTIVE RULE INSPECTOR MODAL ====================
  initRuleInspector() {
    this.currentInspectedRules = [];
    this.ruleFilters = {
      direction: 'ALL',
      protocol: 'ALL',
      search: ''
    };

    // Close buttons
    document.getElementById('btn-close-rule-modal')?.addEventListener('click', () => {
      document.getElementById('rule-inspector-modal')?.classList.add('hidden');
    });
    document.getElementById('btn-close-rule-modal-footer')?.addEventListener('click', () => {
      document.getElementById('rule-inspector-modal')?.classList.add('hidden');
    });

    // Direction filter buttons
    document.querySelectorAll('.rule-dir-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.rule-dir-filter-btn').forEach(b => {
          b.className = 'rule-dir-filter-btn px-2.5 py-1 rounded-md text-xs font-normal text-slate-500 hover:text-slate-900 dark:hover:text-white';
        });
        btn.className = 'rule-dir-filter-btn px-2.5 py-1 rounded-md text-xs font-normal bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs';
        this.ruleFilters.direction = btn.getAttribute('data-dir') || 'ALL';
        this.ruleCurrentPage = 1;
        this.applyRuleFilters();
      });
    });

    // Protocol filter select
    document.getElementById('rule-proto-filter')?.addEventListener('change', (e) => {
      this.ruleFilters.protocol = e.target.value;
      this.ruleCurrentPage = 1;
      this.applyRuleFilters();
    });

    // Search input real-time
    document.getElementById('rule-search-input')?.addEventListener('input', (e) => {
      this.ruleFilters.search = e.target.value.toLowerCase().trim();
      this.ruleCurrentPage = 1;
      this.applyRuleFilters();
    });
  }

  openRuleInspector(type, id) {
    if (!this.latestTopology) return;
    const modal = document.getElementById('rule-inspector-modal');
    const titleEl = document.getElementById('rule-modal-title');
    const typeBadge = document.getElementById('rule-modal-type-badge');
    const subtitleEl = document.getElementById('rule-modal-subtitle');
    if (!modal) return;

    this.currentInspectedRules = [];
    this.currentInspectedType = type;
    this.ruleCurrentPage = 1;
    this.currentInspectedSubnetCidr = '';
    let title = 'Security Rules';
    let badge = 'RULES';
    let subtitle = '';

    if (type === 'nsg') {
      let foundNsg = null;
      let parentVcn = null;
      for (const comp of this.latestTopology.compartments || []) {
        for (const vcn of comp.vcns || []) {
          for (const n of vcn.nsgs || []) {
            if (n.id === id) {
              foundNsg = n;
              parentVcn = vcn;
              break;
            }
          }
          for (const sub of vcn.subnets || []) {
            for (const res of sub.resources || []) {
              const vn = res.primary_vnic || {};
              for (const n of vn.nsgs || []) {
                if (n.id === id) {
                  foundNsg = n;
                  parentVcn = vcn;
                  break;
                }
              }
            }
          }
        }
      }

      if (foundNsg) {
        title = `Network Security Group: ${foundNsg.display_name}`;
        badge = 'NSG';
        subtitle = `VCN: ${parentVcn ? parentVcn.display_name : 'Tenancy'}`;
        this.currentInspectedSubnetCidr = parentVcn ? parentVcn.cidr_block : '';
        this.currentInspectedRules = foundNsg.rules || [];
      }
    } else if (type === 'subnet_sls') {
      let foundSub = null;
      let parentVcn = null;
      for (const comp of this.latestTopology.compartments || []) {
        for (const vcn of comp.vcns || []) {
          for (const s of vcn.subnets || []) {
            if (s.id === id) {
              foundSub = s;
              parentVcn = vcn;
              break;
            }
          }
        }
      }

      if (foundSub) {
        title = `Security Lists for Subnet: ${foundSub.display_name}`;
        badge = 'SECURITY LISTS';
        subtitle = `Subnet CIDR: ${foundSub.cidr_block} | VCN: ${parentVcn ? parentVcn.display_name : ''}`;
        this.currentInspectedSubnetCidr = foundSub.cidr_block;
        
        const allRules = [];
        (foundSub.security_lists || []).forEach(sl => {
          (sl.ingress_rules || []).forEach(r => {
            allRules.push({ ...r, direction: 'INGRESS', sl_name: sl.display_name });
          });
          (sl.egress_rules || []).forEach(r => {
            allRules.push({ ...r, direction: 'EGRESS', sl_name: sl.display_name });
          });
        });
        this.currentInspectedRules = allRules;
      }
    } else if (type === 'vcn_nsgs') {
      let foundVcn = null;
      for (const comp of this.latestTopology.compartments || []) {
        for (const v of comp.vcns || []) {
          if (v.id === id) {
            foundVcn = v;
            break;
          }
        }
      }

      if (foundVcn) {
        title = `All NSGs in VCN: ${foundVcn.display_name}`;
        badge = 'VCN NSGs';
        subtitle = `VCN CIDR: ${foundVcn.cidr_block} | Total NSGs: ${(foundVcn.nsgs || []).length}`;
        this.currentInspectedSubnetCidr = foundVcn.cidr_block;
        const allRules = [];
        (foundVcn.nsgs || []).forEach(n => {
          (n.rules || []).forEach(r => {
            allRules.push({ ...r, nsg_name: n.display_name });
          });
        });
        this.currentInspectedRules = allRules;
      }
    } else if (type === 'route_table') {
      let foundRt = null;
      let parentVcn = null;
      for (const comp of this.latestTopology.compartments || []) {
        for (const vcn of comp.vcns || []) {
          for (const rt of vcn.route_tables || []) {
            if (rt.id === id) {
              foundRt = rt;
              parentVcn = vcn;
              break;
            }
          }
          if (foundRt) break;
          for (const sub of vcn.subnets || []) {
            if (sub.route_table && sub.route_table.id === id) {
              foundRt = sub.route_table;
              parentVcn = vcn;
              break;
            }
          }
          if (foundRt) break;
        }
        if (foundRt) break;
        for (const drg of comp.drgs || []) {
          for (const rt of drg.route_tables || []) {
            if (rt.id === id) {
              foundRt = rt;
              break;
            }
          }
          if (foundRt) break;
        }
      }

      if (foundRt) {
        title = `Route Table: ${foundRt.display_name}`;
        badge = 'ROUTE TABLE';
        subtitle = `VCN: ${parentVcn ? parentVcn.display_name : 'Compartment'} | Total Route Rules: ${(foundRt.rules || []).length}`;
        this.currentInspectedType = 'route_table';
        this.currentInspectedRules = (foundRt.rules || []).map(r => ({
          destination: r.destination || '0.0.0.0/0',
          destination_type: r.destination_type || 'CIDR_BLOCK',
          target_type: r.target_type || (r.network_entity_id ? 'Gateway' : 'Local'),
          target_name: r.target_name || r.network_entity_id || 'Gateway Target',
          description: r.description || ''
        }));
      }
    } else if (type === 'sl') {
      let foundSl = null;
      let parentVcn = null;
      for (const comp of this.latestTopology.compartments || []) {
        for (const vcn of comp.vcns || []) {
          for (const sl of vcn.security_lists || []) {
            if (sl.id === id) {
              foundSl = sl;
              parentVcn = vcn;
              break;
            }
          }
          if (foundSl) break;
          for (const sub of vcn.subnets || []) {
            for (const sl of sub.security_lists || []) {
              if (sl.id === id) {
                foundSl = sl;
                parentVcn = vcn;
                break;
              }
            }
            if (foundSl) break;
          }
        }
        if (foundSl) break;
      }

      if (foundSl) {
        title = `Security List: ${foundSl.display_name}`;
        badge = 'SECURITY LIST';
        subtitle = `VCN: ${parentVcn ? parentVcn.display_name : 'Compartment'}`;
        this.currentInspectedType = 'sl';
        this.currentInspectedSubnetCidr = parentVcn ? parentVcn.cidr_block : '';
        const allRules = [];
        (foundSl.ingress_rules || []).forEach(r => {
          allRules.push({ ...r, direction: 'INGRESS', sl_name: foundSl.display_name });
        });
        (foundSl.egress_rules || []).forEach(r => {
          allRules.push({ ...r, direction: 'EGRESS', sl_name: foundSl.display_name });
        });
        this.currentInspectedRules = allRules;
      }
    }

    if (titleEl) titleEl.innerText = title;
    if (typeBadge) typeBadge.innerText = badge;
    if (subtitleEl) subtitleEl.innerText = subtitle;

    // Toggle direction and protocol filter blocks for route table vs security list
    const dirContainer = document.querySelector('.rule-dir-filter-btn')?.closest('.flex.items-center.gap-2');
    const protoContainer = document.getElementById('rule-proto-filter')?.closest('.flex.items-center.gap-2');
    if (type === 'route_table') {
      if (dirContainer) dirContainer.classList.add('hidden');
      if (protoContainer) protoContainer.classList.add('hidden');
    } else {
      if (dirContainer) dirContainer.classList.remove('hidden');
      if (protoContainer) protoContainer.classList.remove('hidden');
    }

    // Reset filters
    this.ruleFilters = { direction: 'ALL', protocol: 'ALL', search: '' };
    const searchInput = document.getElementById('rule-search-input');
    if (searchInput) {
      searchInput.value = '';
      searchInput.placeholder = (type === 'route_table')
        ? 'Filter routes by destination CIDR, target, or description...'
        : 'Filter by IP, CIDR, port, or text...';
    }
    const protoSelect = document.getElementById('rule-proto-filter');
    if (protoSelect) protoSelect.value = 'ALL';
    document.querySelectorAll('.rule-dir-filter-btn').forEach(b => {
      b.className = b.getAttribute('data-dir') === 'ALL'
        ? 'rule-dir-filter-btn px-2.5 py-1 rounded-md text-xs font-normal bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
        : 'rule-dir-filter-btn px-2.5 py-1 rounded-md text-xs font-normal text-slate-500 hover:text-slate-900 dark:hover:text-white';
    });

    this.applyRuleFilters();
    modal.classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons();
  }

  applyRuleFilters() {
    const bodyEl = document.getElementById('rule-modal-body');
    const countEl = document.getElementById('rule-count-label');
    const pagContainer = document.getElementById('rule-pagination-container');
    if (!bodyEl) return;

    const { direction, protocol, search } = this.ruleFilters;

    // 1. ROUTE TABLE INSPECTOR TABLE VIEW (Exact layout as per user Snap 4)
    if (this.currentInspectedType === 'route_table') {
      const filtered = this.currentInspectedRules.filter(r => {
        if (search) {
          const text = `${r.destination || ''} ${r.target_name || ''} ${r.target_type || ''} ${r.description || ''}`.toLowerCase();
          if (!text.includes(search)) return false;
        }
        return true;
      });

      const totalRules = filtered.length;
      const totalPages = Math.ceil(totalRules / this.rulePageSize) || 1;
      this.ruleCurrentPage = Math.max(1, Math.min(this.ruleCurrentPage, totalPages));
      const startIdx = (this.ruleCurrentPage - 1) * this.rulePageSize;
      const pageItems = filtered.slice(startIdx, startIdx + this.rulePageSize);

      if (countEl) {
        countEl.innerText = `Showing ${pageItems.length ? startIdx + 1 : 0}-${Math.min(startIdx + pageItems.length, totalRules)} of ${totalRules} route rules`;
      }

      if (filtered.length === 0) {
        bodyEl.innerHTML = `
          <div class="text-center py-12 text-slate-400">
            <i data-lucide="compass" class="w-10 h-10 mx-auto mb-2 opacity-50 text-amber-500"></i>
            <p class="text-sm font-normal">No route rules matched your filter criteria.</p>
          </div>
        `;
        if (pagContainer) pagContainer.innerHTML = '';
        if (window.lucide) window.lucide.createIcons();
        return;
      }

      bodyEl.innerHTML = `
        <div class="overflow-x-auto rounded-xl border-2 border-slate-200 dark:border-slate-800 shadow-sm bg-white dark:bg-[#151926]">
          <table class="w-full text-left text-xs border-collapse">
            <thead>
              <tr class="bg-amber-100/80 dark:bg-amber-950/60 border-b-2 border-amber-300 dark:border-amber-800 text-slate-900 dark:text-amber-100">
                <th class="py-3 px-4 font-semibold uppercase tracking-wider text-[11px] w-1/4">destination</th>
                <th class="py-3 px-4 font-semibold uppercase tracking-wider text-[11px] w-1/3">target</th>
                <th class="py-3 px-4 font-semibold uppercase tracking-wider text-[11px]">description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200 dark:divide-slate-800">
              ${pageItems.map((r, idx) => `
                <tr class="hover:bg-amber-50/50 dark:hover:bg-amber-950/20 transition ${idx % 2 === 1 ? 'bg-slate-50/40 dark:bg-slate-900/30' : ''}">
                  <td class="py-3 px-4 font-mono font-medium text-emerald-700 dark:text-emerald-400">
                    <span class="px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-300 dark:border-emerald-700 text-xs inline-block">
                      ${this.escape(r.destination || '0.0.0.0/0')}
                    </span>
                  </td>
                  <td class="py-3 px-4 font-medium text-slate-900 dark:text-white">
                    <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/70 text-sky-950 dark:text-sky-200 border border-sky-300 dark:border-sky-700 font-mono text-xs">
                      <i data-lucide="network" class="w-3.5 h-3.5 text-sky-500 shrink-0"></i>
                      <span>${this.escape(r.target_name || r.target_type || 'Target Gateway')}</span>
                    </span>
                  </td>
                  <td class="py-3 px-4 text-slate-700 dark:text-slate-300 text-xs">
                    ${this.escape(r.description || `Traffic to ${r.destination} via ${r.target_name || r.target_type}`)}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;

      this.renderRulePagination(totalRules, totalPages);
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    // 2. SECURITY LISTS & NSG INSPECTOR TABLE VIEW (Exact layout as per user Snap 3)
    const filtered = this.currentInspectedRules.filter(r => {
      if (direction !== 'ALL') {
        const rDir = (r.direction || 'INGRESS').toUpperCase();
        if (rDir !== direction) return false;
      }

      if (protocol !== 'ALL') {
        const rProto = (r.protocol || 'ALL').toUpperCase();
        if (protocol === 'TCP' && !rProto.includes('TCP') && rProto !== '6') return false;
        if (protocol === 'UDP' && !rProto.includes('UDP') && rProto !== '17') return false;
        if (protocol === 'ICMP' && !rProto.includes('ICMP') && rProto !== '1') return false;
      }

      if (search) {
        const text = `${r.cidr || ''} ${r.ports || ''} ${r.description || ''} ${r.sl_name || ''} ${r.nsg_name || ''} ${r.protocol || ''}`.toLowerCase();
        if (!text.includes(search)) return false;
      }

      return true;
    });

    const totalRules = filtered.length;
    const totalPages = Math.ceil(totalRules / this.rulePageSize) || 1;
    this.ruleCurrentPage = Math.max(1, Math.min(this.ruleCurrentPage, totalPages));
    const startIdx = (this.ruleCurrentPage - 1) * this.rulePageSize;
    const pageItems = filtered.slice(startIdx, startIdx + this.rulePageSize);

    if (countEl) {
      countEl.innerText = `Showing ${pageItems.length ? startIdx + 1 : 0}-${Math.min(startIdx + pageItems.length, totalRules)} of ${totalRules} rules`;
    }

    if (filtered.length === 0) {
      bodyEl.innerHTML = `
        <div class="text-center py-12 text-slate-400">
          <i data-lucide="shield-alert" class="w-10 h-10 mx-auto mb-2 opacity-50"></i>
          <p class="text-sm font-normal">No security rules matched your filter criteria.</p>
        </div>
      `;
      if (pagContainer) pagContainer.innerHTML = '';
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    bodyEl.innerHTML = `
      <div class="overflow-x-auto rounded-xl border-2 border-slate-200 dark:border-slate-800 shadow-sm bg-white dark:bg-[#151926]">
        <table class="w-full text-left text-xs border-collapse">
          <thead>
            <tr class="bg-emerald-100/90 dark:bg-emerald-950/80 border-b-2 border-emerald-300 dark:border-emerald-800 text-slate-950 dark:text-emerald-100">
              <th class="py-3 px-3 font-bold uppercase tracking-wider text-[11px] whitespace-nowrap">Direction</th>
              <th class="py-3 px-3 font-bold uppercase tracking-wider text-[11px] whitespace-nowrap">Source CIDR</th>
              <th class="py-3 px-3 font-bold uppercase tracking-wider text-[11px] whitespace-nowrap">Source Port</th>
              <th class="py-3 px-3 font-bold uppercase tracking-wider text-[11px] whitespace-nowrap">Destination IP</th>
              <th class="py-3 px-3 font-bold uppercase tracking-wider text-[11px] whitespace-nowrap">Destination Port</th>
              <th class="py-3 px-4 font-bold uppercase tracking-wider text-[11px]">Description</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 dark:divide-slate-800">
            ${pageItems.map((r, idx) => {
              const isIngress = (r.direction || 'INGRESS').toUpperCase() === 'INGRESS';
              const srcIp = isIngress ? (r.cidr || r.source || '0.0.0.0/0') : (this.currentInspectedSubnetCidr || 'This Subnet');
              const dstIp = isIngress ? (this.currentInspectedSubnetCidr || 'This Subnet') : (r.cidr || r.destination || '0.0.0.0/0');
              const srcPort = r.source_port || r.source_ports || 'All';
              const dstPortRaw = r.ports || r.destination_port || 'All';
              const proto = r.protocol || 'ALL';
              const dstPortDisplay = proto !== 'ALL' ? `${proto} [${dstPortRaw}]` : `${dstPortRaw} (ALL)`;
              const dirClass = isIngress 
                ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200 border-emerald-400 dark:border-emerald-700'
                : 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200 border-sky-400 dark:border-sky-700';
              const dirIcon = isIngress ? 'arrow-down-left' : 'arrow-up-right';

              return `
                <tr class="hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 transition ${idx % 2 === 1 ? 'bg-slate-50/40 dark:bg-slate-900/30' : ''}">
                  <td class="py-3 px-3 whitespace-nowrap">
                    <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[11px] font-bold border ${dirClass}">
                      <i data-lucide="${dirIcon}" class="w-3.5 h-3.5"></i>
                      <span>${r.direction || 'INGRESS'}</span>
                    </span>
                  </td>
                  <td class="py-3 px-3 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                    ${srcIp}
                  </td>
                  <td class="py-3 px-3 font-mono text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    ${srcPort}
                  </td>
                  <td class="py-3 px-3 font-mono text-xs font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap">
                    ${dstIp}
                  </td>
                  <td class="py-3 px-3 font-mono text-xs font-bold text-slate-900 dark:text-white whitespace-nowrap">
                    <span class="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700">
                      ${dstPortDisplay}
                    </span>
                  </td>
                  <td class="py-3 px-4 text-xs text-slate-700 dark:text-slate-300">
                    ${this.escape(r.description || '-')}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

    this.renderRulePagination(totalRules, totalPages);
    if (window.lucide) window.lucide.createIcons();
  }

  renderRulePagination(totalRules, totalPages) {
    const pagContainer = document.getElementById('rule-pagination-container');
    if (!pagContainer) return;

    if (totalRules <= this.rulePageSize) {
      pagContainer.innerHTML = `<span class="text-xs text-slate-500 dark:text-slate-400">Total: ${totalRules} rules (1 page)</span>`;
      return;
    }

    const cur = this.ruleCurrentPage;
    let pagesHtml = '';

    // Prev Button
    pagesHtml += `
      <button type="button" onclick="window.app.changeRulePage(${cur - 1})" 
        class="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium ${cur === 1 ? 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-800 text-slate-400' : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-700'}"
        ${cur === 1 ? 'disabled' : ''}>
        &larr; Prev
      </button>
    `;

    // Page Pills
    for (let p = 1; p <= totalPages; p++) {
      if (totalPages > 8 && Math.abs(p - cur) > 2 && p !== 1 && p !== totalPages) {
        if (p === 2 || p === totalPages - 1) {
          pagesHtml += `<span class="px-1 text-slate-400">...</span>`;
        }
        continue;
      }
      pagesHtml += `
        <button type="button" onclick="window.app.changeRulePage(${p})" 
          class="w-7 h-7 flex items-center justify-center rounded-md border text-xs font-medium ${p === cur ? 'bg-[#C74634] text-white border-[#C74634] font-bold shadow-xs' : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'}">
          ${p}
        </button>
      `;
    }

    // Next Button
    pagesHtml += `
      <button type="button" onclick="window.app.changeRulePage(${cur + 1})" 
        class="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium ${cur === totalPages ? 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-800 text-slate-400' : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-700'}"
        ${cur === totalPages ? 'disabled' : ''}>
        Next &rarr;
      </button>
    `;

    pagContainer.innerHTML = pagesHtml;
  }

  changeRulePage(newPage) {
    this.ruleCurrentPage = newPage;
    this.applyRuleFilters();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.app = new AppController();
});
