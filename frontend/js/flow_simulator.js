/**
 * Interactive Flow Simulator & Live Path Validator.
 * Evaluates Route Rules, Security Lists, NSGs, and Gateways,
 * displaying detailed hop-by-hop diagnostics and highlighting the canvas path.
 */

class FlowSimulator {
  constructor(visualizer) {
    this.visualizer = visualizer;
    this.topology = null;
    this.activeTraceResult = null;

    window.flowSimulator = this;

    this.bindEvents();
  }

  bindEvents() {
    // Open from header button
    document.getElementById('btn-flow-tracer')?.addEventListener('click', () => {
      this.openTracer();
    });

    // Close buttons
    document.getElementById('btn-close-flow-tracer')?.addEventListener('click', () => {
      this.closeTracer();
    });
    document.getElementById('btn-close-tracer-footer')?.addEventListener('click', () => {
      this.closeTracer();
    });

    // Destination tab toggle
    const tabIp = document.getElementById('tab-dest-ip');
    const tabVm = document.getElementById('tab-dest-vm');
    const destIpBox = document.getElementById('dest-ip-container');
    const destVmBox = document.getElementById('dest-vm-container');

    tabIp?.addEventListener('click', () => {
      tabIp.className = 'px-2.5 py-1 rounded-md bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs';
      tabVm.className = 'px-2.5 py-1 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200';
      destIpBox?.classList.remove('hidden');
      destVmBox?.classList.add('hidden');
    });

    tabVm?.addEventListener('click', () => {
      tabVm.className = 'px-2.5 py-1 rounded-md bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs';
      tabIp.className = 'px-2.5 py-1 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200';
      destVmBox?.classList.remove('hidden');
      destIpBox?.classList.add('hidden');
    });

    // Preset destination IP buttons
    document.querySelectorAll('.preset-dest-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const ipInput = document.getElementById('tracer-dest-ip');
        if (ipInput) ipInput.value = btn.getAttribute('data-ip');
      });
    });

    // Preset port buttons
    document.querySelectorAll('.preset-port-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const portInput = document.getElementById('tracer-port');
        const protoSelect = document.getElementById('tracer-protocol');
        if (portInput) portInput.value = btn.getAttribute('data-port');
        if (protoSelect) protoSelect.value = btn.getAttribute('data-proto') || 'TCP';
      });
    });

    // Start Trace action
    document.getElementById('btn-start-trace')?.addEventListener('click', () => {
      this.executeTrace();
    });

    // Highlight on canvas button
    document.getElementById('btn-show-canvas-path')?.addEventListener('click', () => {
      this.showOnCanvas();
    });

    // Close immediately on Escape key (Capture Phase)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'Esc') {
        const modal = document.getElementById('flow-tracer-modal');
        if (modal && !modal.classList.contains('hidden')) {
          this.closeTracer();
        }
      }
    }, true);
  }

  populateDropdowns(topology) {
    this.topology = topology;
    const srcSelect = document.getElementById('tracer-source-select');
    const destVmSelect = document.getElementById('tracer-dest-vm-select');
    if (!srcSelect || !destVmSelect || !topology) return;

    srcSelect.innerHTML = '';
    destVmSelect.innerHTML = '<option value="">-- Choose Target Instance --</option>';

    let instances = [];
    (topology.compartments || []).forEach(comp => {
      (comp.vcns || []).forEach(vcn => {
        (vcn.subnets || []).forEach(sub => {
          (sub.resources || []).forEach(res => {
            instances.push({
              id: res.id,
              name: res.name,
              ip: (res.private_ips || [])[0] || 'No IP',
              pubIp: (res.public_ips || [])[0] || null,
              subnet: sub.display_name,
              vcn: vcn.display_name,
              comp: comp.name
            });
          });
        });
      });
    });

    if (instances.length === 0) {
      srcSelect.innerHTML = '<option value="">No instances deployed in tenancy</option>';
      destVmSelect.innerHTML = '<option value="">No instances deployed</option>';
      return;
    }

    instances.forEach(inst => {
      const optSrc = document.createElement('option');
      optSrc.value = inst.id;
      optSrc.textContent = `${inst.name} (${inst.ip}) — Subnet: ${inst.subnet} [${inst.vcn}]`;
      srcSelect.appendChild(optSrc);

      const optDest = document.createElement('option');
      optDest.value = inst.id;
      optDest.textContent = `${inst.name} (${inst.ip}) — ${inst.subnet}`;
      destVmSelect.appendChild(optDest);
    });
  }

  openTracer(preferredSourceId = null) {
    const modal = document.getElementById('flow-tracer-modal');
    if (!modal) return;

    if (!this.topology && window.app) {
      this.populateDropdowns(window.app.latestTopology);
    }

    if (preferredSourceId) {
      const srcSelect = document.getElementById('tracer-source-select');
      if (srcSelect) {
        srcSelect.value = preferredSourceId;
      }
    }

    modal.classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons();
  }

  closeTracer() {
    const modal = document.getElementById('flow-tracer-modal');
    if (modal) modal.classList.add('hidden');
  }

  async executeTrace() {
    const srcSelect = document.getElementById('tracer-source-select');
    const sourceId = srcSelect ? srcSelect.value : null;

    if (!sourceId) {
      alert('Please select a source workload instance.');
      return;
    }

    const tabIpActive = !document.getElementById('dest-ip-container')?.classList.contains('hidden');
    let destination = '';
    let destType = 'ip';

    if (tabIpActive) {
      destination = document.getElementById('tracer-dest-ip')?.value?.trim();
      destType = 'ip';
      if (!destination) {
        alert('Please enter a destination IP address, CIDR, or domain.');
        return;
      }
    } else {
      destination = document.getElementById('tracer-dest-vm-select')?.value;
      destType = 'instance';
      if (!destination) {
        alert('Please choose a destination instance.');
        return;
      }
    }

    const protocol = document.getElementById('tracer-protocol')?.value || 'TCP';
    const port = parseInt(document.getElementById('tracer-port')?.value || '443', 10);

    const btn = document.getElementById('btn-start-trace');
    const originalText = btn.innerHTML;
    btn.innerHTML = `<div class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div><span>Validating Path in OCI...</span>`;
    btn.disabled = true;

    try {
      const traceData = {
        source_resource_id: sourceId,
        destination: destination,
        destination_type: destType,
        protocol: protocol,
        port: port
      };

      const result = await API.traceFlow(traceData);
      this.activeTraceResult = result;
      this.renderTraceResults(result);

      // Auto highlight on canvas as well
      this.showOnCanvas();

    } catch (err) {
      alert(`Trace execution failed: ${err.message}`);
    } finally {
      btn.innerHTML = originalText;
      btn.disabled = false;
      if (window.lucide) window.lucide.createIcons();
    }
  }

  renderTraceResults(res) {
    const resultsBox = document.getElementById('tracer-results-box');
    const verdictBanner = document.getElementById('tracer-verdict-banner');
    const hopsList = document.getElementById('tracer-hops-list');
    const showCanvasBtn = document.getElementById('btn-show-canvas-path');

    if (!resultsBox || !verdictBanner || !hopsList) return;

    resultsBox.classList.remove('hidden');
    showCanvasBtn?.classList.remove('hidden');

    // Verdict Banner: Spacious, high-contrast, bold summary
    const destLabel = res.destination?.fqdn
      ? `${res.destination.fqdn} (${res.destination.ip})`
      : (res.destination?.ip || 'Target');

    if (res.allowed) {
      verdictBanner.className = 'p-3.5 rounded-xl text-sm font-semibold bg-emerald-50 dark:bg-emerald-950/80 text-emerald-950 dark:text-emerald-100 border-2 border-emerald-500 dark:border-emerald-600 flex items-center gap-3 shadow-sm';
      verdictBanner.innerHTML = `
        <div class="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold shrink-0 shadow-xs">
          <i data-lucide="check" class="w-5 h-5"></i>
        </div>
        <div class="flex-1">
          <span class="text-sm font-bold block text-emerald-950 dark:text-emerald-100">TRAFFIC ALLOWED &bull; Delivery Permitted</span>
          <span class="text-xs sm:text-sm font-medium text-emerald-900 dark:text-emerald-200 mt-0.5 block">${res.protocol} port ${res.port} &rarr; ${destLabel} is permitted by all security rules and route tables.</span>
        </div>
      `;
    } else {
      verdictBanner.className = 'p-3.5 rounded-xl text-sm font-semibold bg-rose-50 dark:bg-rose-950/80 text-rose-950 dark:text-rose-100 border-2 border-rose-500 dark:border-rose-600 flex items-center gap-3 shadow-sm';
      verdictBanner.innerHTML = `
        <div class="w-8 h-8 rounded-xl bg-rose-600 text-white flex items-center justify-center font-bold shrink-0 shadow-xs">
          <i data-lucide="x" class="w-5 h-5"></i>
        </div>
        <div class="flex-1">
          <span class="text-sm font-bold block text-rose-950 dark:text-rose-100">TRAFFIC BLOCKED &bull; Dropped at ${res.blocked_stage}</span>
          <span class="text-xs sm:text-sm font-medium text-rose-900 dark:text-rose-200 mt-0.5 block">${res.blocked_reason}</span>
        </div>
      `;
    }

    // Step-by-Step Hops List: Clean, high-clarity, readable human text (no tiny faded text)
    hopsList.innerHTML = (res.hops || []).map(hop => {
      let icon = 'check-circle';
      let iconColor = 'text-emerald-600 dark:text-emerald-400';
      let badgeColor = 'bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border-emerald-400 dark:border-emerald-700';

      if (hop.status === 'BLOCKED') {
        icon = 'x-circle';
        iconColor = 'text-rose-600 dark:text-rose-400';
        badgeColor = 'bg-rose-100 text-rose-950 dark:bg-rose-950 dark:text-rose-200 border-rose-400 dark:border-rose-700';
      } else if (hop.status === 'WARNING') {
        icon = 'alert-triangle';
        iconColor = 'text-amber-600 dark:text-amber-400';
        badgeColor = 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200 border-amber-400 dark:border-amber-700';
      }

      return `
        <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700 text-sm flex items-start gap-3 transition shadow-2xs">
          <div class="mt-0.5 shrink-0 ${iconColor}">
            <i data-lucide="${icon}" class="w-5 h-5"></i>
          </div>
          <div class="flex-1">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-sm text-slate-950 dark:text-white">${hop.step}. ${hop.title}</span>
              <span class="px-2.5 py-0.5 rounded text-xs font-bold border ${badgeColor}">${hop.status}</span>
            </div>
            <p class="text-xs sm:text-sm text-slate-800 dark:text-slate-200 font-medium leading-relaxed mt-1">${hop.details}</p>
          </div>
        </div>
      `;
    }).join('');

    if (window.lucide) window.lucide.createIcons();
  }

  showOnCanvas() {
    if (!this.activeTraceResult) return;
    const res = this.activeTraceResult;

    // Resolve destination VM ID properly (handles both res.destination.id and res.destination.resource_id)
    const destVmId = res.destination ? (res.destination.id || res.destination.resource_id || null) : null;
    const destSubId = res.destination ? res.destination.subnet_id : null;
    const srcVmId = res.source ? res.source.id : null;
    const srcSubId = res.source ? (res.source.subnet_id || null) : null;
    const srcGwId = res.source ? (res.source.gateway_id || null) : null;
    const destGwId = res.destination_gateway_id || null;
    const drgId = res.drg_id || null;

    if (this.visualizer && srcVmId) {
      this.visualizer.highlightTrafficChain({
        sourceId: srcVmId,
        sourceSubId: srcSubId,
        sourceGwId: srcGwId,
        sourceGwType: res.source?.gateway_type || null,
        sourceGwName: res.source?.gateway_name || null,
        drgId: drgId,
        destGwId: destGwId,
        destSubId: destSubId,
        destId: destVmId,
        destIp: res.destination?.ip || null,
        destFqdn: res.destination?.fqdn || null,
        isAllowed: res.allowed,
        blockedStage: res.blocked_stage,
        blockedReason: res.blocked_reason,
        blockedElementId: res.blocked_element_id,
        destVmState: res.destination?.state,
        isDestUnresponsive: res.destination?.is_unresponsive,
        pathElements: res.path_elements || [],
        isLiveTrace: true
      });
    }

    this.closeTracer();
  }
}
