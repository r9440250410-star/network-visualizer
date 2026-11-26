/**
 * Hover Inspector: 4-Second Hover Timer & Ultra-Detailed High-Clarity Floating Card.
 * Displays attached Route Table rules, Security Lists, NSGs, Gateways, and End-to-End Traffic Chains.
 * Supports instant click-to-open with zero raw OCIDs and crisp, high-contrast typography.
 */

class HoverInspector {
  constructor() {
    this.hoverTimer = null;
    this.countdownInterval = null;
    this.currentTarget = null;
    this.remainingSeconds = 4;
    this.isPinned = false;

    window.hoverInspector = this;

    this.createDomElements();
    this.bindHoverListeners();
  }

  createDomElements() {
    // Floating Ultra-Detailed Inspection Card (100% Solid Opaque, High-Contrast, Spacious Sizing)
    this.card = document.createElement('div');
    this.card.id = 'hover-detail-card';
    this.card.className = 'fixed hidden z-50 w-[540px] max-w-[96vw] max-h-[82vh] overflow-y-auto bg-white dark:bg-[#161a26] opacity-100 border-2 border-slate-400 dark:border-slate-600 rounded-2xl shadow-[0_25px_50px_rgba(0,0,0,0.45)] p-6 text-sm text-slate-900 dark:text-slate-100 transition-all select-text';
    document.body.appendChild(this.card);
  }

  bindHoverListeners() {
    const container = document.getElementById('canvas-container');
    if (!container) return;

    container.addEventListener('mousemove', (e) => {
      // Find eligible targets across the entire UI
      const target = e.target.closest('.resource-card, .node-card, [id^="subnet-"], [id^="gw-"], [id^="rt-"], .route-table-badge, .gateway-node');
      
      if (!target) {
        this.cancelHover();
        return;
      }

      if (this.currentTarget !== target) {
        this.startHover(target, e.clientX, e.clientY);
      } else {
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
      }
    });

    container.addEventListener('mouseleave', () => this.cancelHover());

    // Dismiss card when clicking outside unless pinned
    document.addEventListener('click', (e) => {
      if (!this.isPinned && !e.target.closest('#hover-detail-card, .resource-card, [id^="subnet-"], [id^="gw-"], [id^="rt-"], [id^="sl-"], .route-table-badge, [onclick*="openRuleInspector"]')) {
        this.hideCard();
      }
    });

    // Dismiss immediately on Escape key (Capture Phase)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'Esc') {
        this.hideCard();
        this.cancelHover();
      }
    }, true);
  }

  startHover(target, clientX, clientY) {
    if (this.isPinned) return;
    this.cancelHover();

    this.currentTarget = target;
    this.lastClientX = clientX;
    this.lastClientY = clientY;

    // Strict 4-Second Hover: Only show details popup if mouse stays on the resource for more than 4 seconds.
    this.hoverTimer = setTimeout(() => {
      if (this.currentTarget === target) {
        this.showDetailedInspection(target, this.lastClientX, this.lastClientY);
      }
    }, 4000);
  }

  cancelHover() {
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
    this.currentTarget = null;
    if (!this.isPinned) {
      this.hideCard();
    }
  }

  positionElement(el, x, y) {
    const elWidth = el.offsetWidth || 540;
    const elHeight = el.offsetHeight || 420;
    const maxX = window.innerWidth - elWidth - 20;
    const maxY = window.innerHeight - elHeight - 20;

    const posX = Math.min(Math.max(x, 15), Math.max(maxX, 15));
    const posY = Math.min(Math.max(y, 15), Math.max(maxY, 15));

    el.style.left = `${posX}px`;
    el.style.top = `${posY}px`;
  }

  setCardWidth(widthClass) {
    this.card.classList.remove('w-[540px]', 'w-[640px]', 'w-[680px]', 'w-[760px]', 'w-[900px]');
    this.card.classList.add(widthClass);
  }

  /**
   * Show intelligent, behavior-driven root-cause & live OCI log verification for an LB backend
   */
  async showBackendDiagnosis(lbId, bsName, backendIp, backendPort, triggerElement) {
    const topology = window.app ? window.app.latestTopology : null;
    if (!topology || !triggerElement) return;

    let lbRes = null, lbCompId = null, bsObj = null, bObj = null, matchedVm = null;
    for (const comp of (topology.compartments || [])) {
      for (const vcn of (comp.vcns || [])) {
        for (const sub of (vcn.subnets || [])) {
          for (const r of (sub.resources || [])) {
            if (r.kind === 'LOAD_BALANCER' && r.id === lbId) {
              lbRes = r;
              lbCompId = comp.id;
              bsObj = (r.backend_sets || []).find(s => s.name === bsName);
              if (bsObj) {
                bObj = (bsObj.backends || []).find(b => b.ip_address === backendIp && Number(b.port) === Number(backendPort));
              }
            } else if (r.kind !== 'LOAD_BALANCER') {
              const allIps = [...(r.private_ips || []), ...(r.public_ips || [])].map(x => String(x).split('/')[0].trim());
              if (allIps.includes(String(backendIp).trim())) {
                matchedVm = r;
              }
            }
          }
        }
      }
    }

    if (!lbRes || !bsObj || !bObj) return;

    const st = String(bObj.status || 'UNKNOWN').toUpperCase();
    const hc = bsObj.health_check || {};
    const hcProto = String(hc.protocol || 'HTTP').toUpperCase();
    const hcPort = Number(hc.port || backendPort || 80);
    const urlPath = hc.url_path || '/';
    const vmName = matchedVm ? matchedVm.name : 'Backend Server';
    const vmState = matchedVm ? String(matchedVm.state || 'UNKNOWN').toUpperCase() : 'UNKNOWN';
    const rawOs = (matchedVm && matchedVm.image_name ? matchedVm.image_name : '').toLowerCase();
    const osType = rawOs.includes('windows') ? 'Windows' : (rawOs ? 'Linux' : 'Workload');
    const lbIps = (lbRes.ips || lbRes.public_ips || lbRes.private_ips || []).join(', ') || 'LB';
    const diagnosis = bObj.health_diagnosis || bObj.health_reason || (st === 'OK' ? 'Backend is healthy and passing health checks.' : 'Health check failing.');

    // Build dynamic behavior-driven steps (NOT static boilerplate)
    const steps = [];
    if (st === 'OK') {
      steps.push(`Traffic & Health Check (${hcProto}:${hcPort}) are succeeding from Load Balancer (${lbIps}) to ${vmName} (${backendIp}:${backendPort}).`);
    } else {
      if (vmState !== 'RUNNING' && vmState !== 'UNKNOWN') {
        steps.push(`Start instance "${vmName}" in OCI Console (currently ${vmState}) — LB probes cannot reach a stopped VNIC.`);
        steps.push(`Confirm the application on port ${hcPort} starts automatically on boot.`);
      } else if (diagnosis.toLowerCase().includes('blocked by') || diagnosis.toLowerCase().includes('no route')) {
        steps.push(`Update the blocking OCI Security List / NSG / Route Table identified above to permit ${hcProto === 'HTTP' || hcProto === 'HTTPS' ? 'TCP' : hcProto}:${hcPort} from LB subnet.`);
      } else {
        // OCI network allows & VM is running -> inspect exact OS/port/app behavior
        if (Number(backendPort) !== hcPort) {
          steps.push(`Port Mismatch Detected: Backend traffic port is ${backendPort}, but Health Check is probing ${hcProto}:${hcPort}. Update Backend Set "${bsName}" Health Check port to ${backendPort} (or run a listener on ${hcPort}).`);
        }
        if (String(bObj.health_reason || '').toLowerCase().includes('invalid status')) {
          steps.push(`TCP ${hcPort} is reachable, but HTTP GET "${urlPath}" returned a non-200 status. Verify web server virtual host / health endpoint "${urlPath}" on ${vmName}.`);
        } else if (osType === 'Windows') {
          steps.push(`On Windows (${vmName}): Run "netstat -ano | findstr :${hcPort}" in PowerShell/CMD to verify a service is actually listening on 0.0.0.0:${hcPort}.`);
          steps.push(`Check Windows Defender Firewall Inbound Rules to allow TCP ${hcPort} from OCI LB probe subnet.`);
        } else {
          steps.push(`On Linux (${vmName}): Run "ss -tulpn | grep :${hcPort}" to confirm the service is listening on 0.0.0.0:${hcPort} (not just 127.0.0.1).`);
          steps.push(`Check OS firewall ("sudo firewall-cmd --list-ports" or "sudo iptables -L -n") to ensure TCP ${hcPort} is permitted.`);
        }
      }
    }

    const statusColor = st === 'CRITICAL' ? 'rose' : st === 'WARNING' ? 'amber' : 'emerald';
    this.setCardWidth('w-[680px]');
    this.card.innerHTML = `
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3.5">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-${statusColor}-500/15 text-${statusColor}-600 dark:text-${statusColor}-400 flex items-center justify-center font-bold border border-${statusColor}-500/30 shrink-0">
            <i data-lucide="${st === 'OK' ? 'check-circle' : 'alert-octagon'}" class="w-5 h-5"></i>
          </div>
          <div>
            <h3 class="font-bold text-base text-slate-950 dark:text-white leading-tight">${vmName} (${backendIp}:${backendPort})</h3>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-semibold mt-0.5">LB: ${lbRes.display_name || lbRes.name} (${lbIps}) &bull; OS: ${osType} &bull; State: ${vmState}</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <span class="px-2.5 py-1 rounded-lg text-xs font-bold bg-${statusColor}-100 text-${statusColor}-950 dark:bg-${statusColor}-950 dark:text-${statusColor}-200 border border-${statusColor}-400 dark:border-${statusColor}-700">${st}</span>
          <button onclick="window.hoverInspector.hideCard()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
      </div>

      <!-- Root Cause Diagnosis -->
      <div class="p-3 rounded-xl bg-${statusColor}-50 dark:bg-${statusColor}-950/40 border-2 border-${statusColor}-300 dark:border-${statusColor}-700 mb-3.5">
        <div class="text-xs font-bold uppercase tracking-wider text-${statusColor}-800 dark:text-${statusColor}-300 mb-1">Local Intelligence Diagnosis</div>
        <div class="text-sm font-bold text-slate-950 dark:text-white">${diagnosis}</div>
      </div>

      <!-- Live Oracle End Logs & Hit Verification -->
      <div id="lb-backend-log-box" class="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 mb-3.5 space-y-1.5">
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400">Oracle End Logs & LB Hit Verification</span>
          <span class="text-xs font-mono text-slate-500">Checking live OCI logs...</span>
        </div>
        <div class="text-xs text-slate-700 dark:text-slate-300 flex items-center gap-2">
          <div class="w-3.5 h-3.5 border-2 border-sky-500 border-t-transparent rounded-full animate-spin"></div>
          <span>Querying OCI Logging (VCN Flow / LB Logs) &amp; live HealthCheckResult for ${backendIp}:${hcPort}...</span>
        </div>
      </div>

      <!-- Dynamic Context-Aware Recommended Steps -->
      <div class="space-y-2">
        <div class="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">Recommended Checks (Based on Observed Behavior)</div>
        <ul class="space-y-1.5">
          ${steps.map((s, i) => `
            <li class="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100 flex items-start gap-2">
              <span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200 font-bold text-xs shrink-0">${i + 1}</span>
              <span>${s}</span>
            </li>
          `).join('')}
        </ul>
      </div>
    `;

    this.isPinned = true;
    const rect = triggerElement.getBoundingClientRect();
    let posX = rect.right + 12;
    let posY = rect.top - 20;
    if (posX + 680 > window.innerWidth) {
      posX = Math.max(15, rect.left - 692);
    }
    this.card.classList.remove('hidden');
    this.positionElement(this.card, posX, posY);
    if (window.lucide) window.lucide.createIcons();

    // Query live OCI Logs + HealthCheckResult on demand
    try {
      const logRes = await window.API.diagnoseLbBackend({
        lb_id: lbId,
        bs_name: bsName,
        backend_ip: backendIp,
        backend_port: Number(backendPort),
        hc_port: hcPort,
        compartment_id: lbCompId
      });
      const logBox = document.getElementById('lb-backend-log-box');
      if (logBox) {
        const hitBadge = logRes.hitting_backend === true
          ? '<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-400 text-[11px] font-bold">Hitting Backend</span>'
          : logRes.hitting_backend === false
            ? '<span class="px-2 py-0.5 rounded bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200 border border-rose-400 text-[11px] font-bold">0 Log Hits</span>'
            : '<span class="px-2 py-0.5 rounded bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200 text-[11px] font-bold">Probe Checked</span>';

        logBox.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400">Oracle End Logs & LB Hit Verification</span>
            ${hitBadge}
          </div>
          <p class="text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100 leading-relaxed">${logRes.log_summary}</p>
          ${logRes.probe_source_ip ? `<div class="text-xs font-mono text-slate-600 dark:text-slate-300">Probe Source IP: <strong class="text-slate-950 dark:text-white">${logRes.probe_source_ip}</strong> ${logRes.probe_timestamp ? `&bull; Last Probe: ${logRes.probe_timestamp}` : ''}</div>` : ''}
          ${(logRes.log_samples || []).length > 0 ? `<div class="mt-1 space-y-1 max-h-24 overflow-y-auto">${logRes.log_samples.map(l => `<div class="text-[11px] font-mono bg-white dark:bg-slate-950 p-1.5 rounded border border-slate-200 dark:border-slate-800 truncate">${l}</div>`).join('')}</div>` : ''}
        `;
      }
    } catch (err) {
      const logBox = document.getElementById('lb-backend-log-box');
      if (logBox) {
        logBox.innerHTML = `<div class="text-xs text-rose-600 dark:text-rose-400 font-semibold">Live OCI log query error: ${err.message}</div>`;
      }
    }
  }

  /**
   * Instantly open the inspection card on user click (bypasses 4-second delay and pins card)
   */
  showImmediate(type, id, triggerElement) {
    const topology = window.app ? window.app.latestTopology : null;
    if (!topology || !triggerElement) return;

    let contentHtml = '';
    let targetWidth = 900;
    if (type === 'route_table') {
      const rtData = this.findRouteTableById(id, topology);
      if (rtData) contentHtml = this.buildRouteTableInspectorHtml(rtData);
      targetWidth = 760;
      this.setCardWidth('w-[760px]');
    } else if (type === 'subnet_sls') {
      const subData = this.findSubnetById(id, topology);
      if (subData) contentHtml = this.buildSubnetSecurityListsHtml(subData);
      this.setCardWidth('w-[900px]');
    } else if (type === 'security_list') {
      const slData = this.findSecurityListById(id, topology);
      if (slData) contentHtml = this.buildSecurityListInspectorHtml(slData);
      this.setCardWidth('w-[900px]');
    } else if (type === 'nsg') {
      const nsgData = this.findNsgById(id, topology);
      if (nsgData) contentHtml = this.buildNsgInspectorHtml(nsgData);
      this.setCardWidth('w-[900px]');
    } else if (type === 'vcn_nsgs') {
      const vcnData = this.findVcnById(id, topology);
      if (vcnData) contentHtml = this.buildVcnNsgsInspectorHtml(vcnData);
      this.setCardWidth('w-[900px]');
    }

    if (!contentHtml) return;

    this.card.innerHTML = contentHtml;
    this.isPinned = true;

    const rect = triggerElement.getBoundingClientRect();
    let posX = rect.right + 12;
    let posY = rect.top - 10;
    if (posX + targetWidth > window.innerWidth) {
      posX = Math.max(15, rect.left - targetWidth - 12);
    }

    this.card.classList.remove('hidden');
    this.positionElement(this.card, posX, posY);

    if (window.lucide) window.lucide.createIcons();
  }

  showDetailedInspection(target, clientX, clientY) {
    const topology = window.app ? window.app.latestTopology : null;
    if (!topology) return;
    this.setCardWidth('w-[540px]');

    let contentHtml = '';

    // 1. Check if Workload / VNIC
    const resourceCard = target.closest('.resource-card');
    if (resourceCard) {
      const resId = resourceCard.id ? resourceCard.id.replace('res-', '') : this.extractIdFromClick(resourceCard);
      const resData = this.findResourceById(resId, topology);
      if (resData) {
        contentHtml = this.buildWorkloadInspectorHtml(resData);
      }
    } 
    // 2. Check if Route Table badge
    else if (target.closest('[id^="rt-"], .route-table-badge')) {
      const rtEl = target.closest('[id^="rt-"], .route-table-badge');
      const rtId = rtEl.id ? rtEl.id.replace('rt-', '') : '';
      const rtData = this.findRouteTableById(rtId, topology);
      if (rtData) {
        contentHtml = this.buildRouteTableInspectorHtml(rtData);
      }
    }
    // 3. Check if Gateway
    else if (target.closest('[id^="gw-"]')) {
      const gwEl = target.closest('[id^="gw-"]');
      const gwId = gwEl.id ? gwEl.id.replace('gw-', '') : '';
      const gwData = this.findGatewayById(gwId, topology);
      if (gwData) {
        contentHtml = this.buildGatewayInspectorHtml(gwData);
      }
    }
    // 4. Check if Subnet
    else if (target.closest('[id^="subnet-"]')) {
      const subEl = target.closest('[id^="subnet-"]');
      const subId = subEl.id.replace('subnet-', '');
      const subData = this.findSubnetById(subId, topology);
      if (subData) {
        contentHtml = this.buildSubnetInspectorHtml(subData);
      }
    }
    // 5. Check if Security List
    else if (target.closest('[id^="sl-"]')) {
      const slEl = target.closest('[id^="sl-"]');
      const slId = slEl.id.replace('sl-', '');
      const slData = this.findSecurityListById(slId, topology);
      if (slData) {
        contentHtml = this.buildSecurityListInspectorHtml(slData);
      }
    }
    // 6. Check if VCN
    else if (target.closest('[id^="vcn-"]')) {
      const vcnEl = target.closest('[id^="vcn-"]');
      const vcnId = vcnEl.id.replace('vcn-', '');
      const vcnData = this.findVcnById(vcnId, topology);
      if (vcnData) {
        contentHtml = this.buildVcnInspectorHtml(vcnData);
      }
    }
    // 7. Check if Central DRG Hub
    else if (target.closest('.centralized-drg-hub, [id^="drg-hub-"]')) {
      const drgEl = target.closest('.centralized-drg-hub, [id^="drg-hub-"]');
      const drgId = drgEl.id ? drgEl.id.replace('drg-hub-', '') : (drgEl.getAttribute('data-drg-id') || '');
      const drgData = this.findDrgById(drgId, topology);
      if (drgData) {
        contentHtml = this.buildDrgInspectorHtml(drgData);
      }
    }

    if (!contentHtml) return;

    this.card.innerHTML = contentHtml;
    this.card.classList.remove('hidden');
    this.positionElement(this.card, clientX + 20, clientY + 10);

    if (window.lucide) window.lucide.createIcons();
  }

  hideCard() {
    this.isPinned = false;
    this.card.classList.add('hidden');
  }

  togglePin() {
    this.isPinned = !this.isPinned;
    const pinBtn = document.getElementById('btn-pin-inspector');
    if (pinBtn) {
      pinBtn.className = this.isPinned 
        ? 'p-1 rounded-md bg-emerald-600 text-white font-bold' 
        : 'p-1 rounded-md bg-slate-200 dark:bg-slate-700 text-slate-500';
    }
  }

  extractIdFromClick(el) {
    const onclickStr = el.getAttribute('onclick') || '';
    const match = onclickStr.match(/'([^']+)'/);
    return match ? match[1] : '';
  }

  /**
   * Resolves raw entity OCIDs (e.g. ocid1.internetgateway...) into clean, human-readable display names.
   * Completely eliminates raw OCID garbage from all popups.
   */
  resolveEntityName(entityId, topology) {
    if (!entityId) return 'Default Gateway';
    if (!topology && window.app) topology = window.app.latestTopology;
    if (!topology) return entityId;

    for (const c of topology.compartments || []) {
      for (const drg of c.drgs || []) {
        if (drg.id === entityId) return drg.name || drg.display_name || 'Central DRG';
      }
      for (const v of c.vcns || []) {
        for (const gw of v.gateways || []) {
          if (gw.id === entityId) return gw.display_name || gw.name || gw.gateway_type;
        }
      }
    }

    if (entityId.includes('internetgateway')) return 'Internet Gateway (IGW)';
    if (entityId.includes('natgateway')) return 'NAT Gateway';
    if (entityId.includes('servicegateway')) return 'Service Gateway (OSN)';
    if (entityId.includes('drgattachment') || entityId.includes('drg')) return 'Dynamic Routing Gateway';
    if (entityId.includes('localpeeringgateway')) return 'Local Peering Gateway';
    return entityId;
  }

  findResourceById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        for (const s of v.subnets || []) {
          for (const r of s.resources || []) {
            if (r.id === id) return { resource: r, subnet: s, vcn: v, compartment: c };
          }
        }
      }
    }
    return null;
  }

  findSubnetById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        for (const s of v.subnets || []) {
          if (s.id === id) return { subnet: s, vcn: v, compartment: c };
        }
      }
    }
    return null;
  }

  findRouteTableById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        for (const rt of v.route_tables || []) {
          if (rt.id === id) return { route_table: rt, vcn: v, compartment: c };
        }
        for (const s of v.subnets || []) {
          if (s.route_table && s.route_table.id === id) {
            return { route_table: s.route_table, subnet: s, vcn: v, compartment: c };
          }
        }
      }
    }
    return null;
  }

  findGatewayById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        for (const gw of v.gateways || []) {
          if (gw.id === id) return { gateway: gw, vcn: v, compartment: c };
        }
      }
      for (const drg of c.drgs || []) {
        if (drg.id === id) return { gateway: { ...drg, gateway_type: 'drgs' }, compartment: c };
      }
      for (const ipsec of c.ipsec_connections || []) {
        if (ipsec.id === id) return { gateway: { ...ipsec, gateway_type: 'ipsec_connections' }, compartment: c };
      }
      for (const fc of c.fastconnect_circuits || []) {
        if (fc.id === id) return { gateway: { ...fc, gateway_type: 'fastconnect_circuits' }, compartment: c };
      }
    }
    return null;
  }

  findSecurityListById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        for (const sl of v.security_lists || []) {
          if (sl.id === id) return { security_list: sl, vcn: v, compartment: c };
        }
        for (const s of v.subnets || []) {
          for (const sl of s.security_lists || []) {
            if (sl.id === id) return { security_list: sl, subnet: s, vcn: v, compartment: c };
          }
        }
      }
    }
    return null;
  }

  findNsgById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        for (const nsg of v.nsgs || []) {
          if (nsg.id === id) return { nsg, vcn: v, compartment: c };
        }
        for (const s of v.subnets || []) {
          for (const r of s.resources || []) {
            const vnic = r.primary_vnic || {};
            for (const nsg of vnic.nsgs || []) {
              if (nsg.id === id) return { nsg, resource: r, subnet: s, vcn: v, compartment: c };
            }
          }
        }
      }
    }
    return null;
  }

  findVcnById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const v of c.vcns || []) {
        if (v.id === id) return { vcn: v, compartment: c };
      }
    }
    return null;
  }

  findDrgById(id, topology) {
    for (const c of topology.compartments || []) {
      for (const d of c.drgs || []) {
        if (d.id === id) return { drg: d, compartment: c };
      }
    }
    return null;
  }

  // ==================== INSPECTOR CARD HTML BUILDERS ====================

  buildRouteTableInspectorHtml(data) {
    const { route_table, vcn } = data;
    const rules = route_table.rules || [];
    const vcnName = vcn ? (vcn.display_name || vcn.name || 'VCN') : 'VCN';

    return `
      <!-- CARD HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3.5 mb-4">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold border border-amber-500/30 shrink-0">
            <i data-lucide="compass" class="w-5 h-5"></i>
          </div>
          <div>
            <h3 class="font-bold text-lg text-slate-950 dark:text-white leading-tight">${route_table.display_name}</h3>
            <p class="text-sm text-slate-700 dark:text-slate-300 font-semibold mt-0.5">VCN: ${vcnName} &bull; ${rules.length} Route Rules</p>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-2 rounded-lg ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-4 h-4"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
      </div>

      <!-- ROUTE TABLE (Exact 3 Columns as per Snap 1: Destination | Target | Description) -->
      <div class="overflow-x-auto max-h-[500px] overflow-y-auto rounded-xl border-2 border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
        ${rules.length > 0 ? `
          <table class="w-full text-left text-sm border-collapse">
            <thead class="sticky top-0 z-10">
              <tr class="bg-emerald-100 dark:bg-emerald-950 border-b-2 border-emerald-300 dark:border-emerald-700 text-slate-950 dark:text-emerald-100">
                <th class="py-3 px-4 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800">Destination</th>
                <th class="py-3 px-4 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800">Target</th>
                <th class="py-3 px-4 font-bold text-sm">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200 dark:divide-slate-800">
              ${rules.map((r, idx) => {
                const targetName = this.resolveEntityName(r.network_entity_id);
                return `
                  <tr class="${idx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-800/40' : 'bg-white dark:bg-slate-900'} hover:bg-amber-50/50 dark:hover:bg-amber-950/20">
                    <td class="py-3 px-4 font-mono text-sm sm:text-base font-bold text-slate-950 dark:text-white border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">${r.destination || '0.0.0.0/0'}</td>
                    <td class="py-3 px-4 text-sm font-bold text-sky-800 dark:text-sky-300 border-r border-slate-200 dark:border-slate-800">${targetName}</td>
                    <td class="py-3 px-4 text-sm font-medium text-slate-800 dark:text-slate-200">${r.description || '-'}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        ` : '<div class="text-base text-slate-600 dark:text-slate-400 italic py-6 text-center">No route rules configured.</div>'}
      </div>
    `;
  }

  /**
   * Shared 6-column Security / NSG Rules table (Exact columns as per Snap 2:
   * Direction | Source cidr | source port | destination ip | destination port | description)
   */
  buildSecurityRulesTableHtml(rules, contextCidr = 'This Subnet / VCN') {
    if (!rules || rules.length === 0) {
      return '<div class="text-base text-slate-600 dark:text-slate-400 italic py-6 text-center">No security rules configured.</div>';
    }
    return `
      <div class="overflow-x-auto max-h-[460px] overflow-y-auto rounded-xl border-2 border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
        <table class="w-full text-left text-sm border-collapse">
          <thead class="sticky top-0 z-10">
            <tr class="bg-emerald-100 dark:bg-emerald-950 border-b-2 border-emerald-300 dark:border-emerald-700 text-slate-950 dark:text-emerald-100">
              <th class="py-3 px-3 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800 whitespace-nowrap">Direction</th>
              <th class="py-3 px-3 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800 whitespace-nowrap">Source CIDR</th>
              <th class="py-3 px-3 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800 whitespace-nowrap">Source Port</th>
              <th class="py-3 px-3 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800 whitespace-nowrap">Destination IP</th>
              <th class="py-3 px-3 font-bold text-sm border-r border-emerald-300/70 dark:border-emerald-800 whitespace-nowrap">Destination Port</th>
              <th class="py-3 px-3 font-bold text-sm">Description</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 dark:divide-slate-800">
            ${rules.map((r, idx) => {
              const dir = (r.direction || 'INGRESS').toUpperCase();
              const isIngress = dir === 'INGRESS';
              const srcCidr = isIngress ? (r.cidr || r.source || '0.0.0.0/0') : contextCidr;
              const dstIp = isIngress ? contextCidr : (r.cidr || r.destination || '0.0.0.0/0');
              const srcPort = r.source_port || r.source_ports || 'All';
              const dstPortRaw = r.ports || r.destination_port || 'All';
              const proto = r.protocol || 'ALL';
              const dstPortDisplay = proto !== 'ALL' ? `${proto} [${dstPortRaw}]` : `${dstPortRaw} (ALL)`;
              const dirBadgeClass = isIngress
                ? 'bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
                : 'bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-200 border-sky-300 dark:border-sky-700';

              return `
                <tr class="${idx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-800/40' : 'bg-white dark:bg-slate-900'} hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20">
                  <td class="py-2.5 px-3 border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">
                    <span class="px-2.5 py-1 rounded font-bold text-xs border ${dirBadgeClass}">${dir}</span>
                  </td>
                  <td class="py-2.5 px-3 font-mono text-sm font-bold text-slate-950 dark:text-white border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">${srcCidr}</td>
                  <td class="py-2.5 px-3 font-mono text-sm font-semibold text-slate-800 dark:text-slate-200 border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">${srcPort}</td>
                  <td class="py-2.5 px-3 font-mono text-sm font-bold text-slate-950 dark:text-white border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">${dstIp}</td>
                  <td class="py-2.5 px-3 font-mono text-sm font-bold text-slate-900 dark:text-slate-100 border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">${dstPortDisplay}</td>
                  <td class="py-2.5 px-3 text-sm font-medium text-slate-800 dark:text-slate-200">${r.description || '-'}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  buildSubnetSecurityListsHtml(data) {
    const { subnet, vcn } = data;
    const secLists = subnet.security_lists || [];
    const contextCidr = subnet.cidr_block || (vcn ? vcn.cidr_block : 'This Subnet');

    let totalRules = 0;
    secLists.forEach(sl => {
      totalRules += (sl.ingress_rules || []).length + (sl.egress_rules || []).length;
    });

    return `
      <!-- CARD HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3.5 mb-4">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold border border-emerald-500/30 shrink-0">
            <i data-lucide="shield-check" class="w-5 h-5"></i>
          </div>
          <div>
            <h3 class="font-bold text-lg text-slate-950 dark:text-white leading-tight">Security Lists for ${subnet.display_name}</h3>
            <p class="text-sm text-slate-700 dark:text-slate-300 font-semibold mt-0.5">Subnet CIDR: <span class="font-mono text-emerald-700 dark:text-emerald-400">${contextCidr}</span> &bull; ${secLists.length} Lists (${totalRules} Rules)</p>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-2 rounded-lg ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-4 h-4"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
      </div>

      <div class="space-y-4 max-h-[540px] overflow-y-auto pr-1">
        ${secLists.length > 0 ? secLists.map(sl => {
          const combined = [
            ...(sl.ingress_rules || []).map(r => ({ ...r, direction: 'INGRESS' })),
            ...(sl.egress_rules || []).map(r => ({ ...r, direction: 'EGRESS' }))
          ];
          return `
            <div class="space-y-2.5">
              <div class="flex items-center justify-between text-sm font-bold text-slate-950 dark:text-white">
                <span class="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300">
                  <i data-lucide="shield" class="w-4 h-4 text-emerald-600 dark:text-emerald-400"></i>
                  <span>${sl.display_name}</span>
                </span>
                <span class="font-mono text-slate-700 dark:text-slate-200">${(sl.ingress_rules || []).length} in / ${(sl.egress_rules || []).length} out</span>
              </div>
              ${this.buildSecurityRulesTableHtml(combined, contextCidr)}
            </div>
          `;
        }).join('') : '<div class="text-base text-slate-600 dark:text-slate-400 italic py-6 text-center">No security lists attached.</div>'}
      </div>
    `;
  }

  buildSecurityListInspectorHtml(data) {
    const { security_list, vcn } = data;
    const inRules = (security_list.ingress_rules || []).map(r => ({ ...r, direction: 'INGRESS' }));
    const egRules = (security_list.egress_rules || []).map(r => ({ ...r, direction: 'EGRESS' }));
    const combined = [...inRules, ...egRules];
    const vcnName = vcn ? (vcn.display_name || vcn.name || 'VCN') : 'VCN';
    const contextCidr = vcn ? (vcn.cidr_block || 'This VCN') : 'This VCN';

    return `
      <!-- CARD HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3.5 mb-4">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold border border-emerald-500/30 shrink-0">
            <i data-lucide="shield-check" class="w-5 h-5"></i>
          </div>
          <div>
            <h3 class="font-bold text-lg text-slate-950 dark:text-white leading-tight">${security_list.display_name}</h3>
            <p class="text-sm text-slate-700 dark:text-slate-300 font-semibold mt-0.5">Security List &bull; VCN: ${vcnName} &bull; ${inRules.length} In / ${egRules.length} Out</p>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-2 rounded-lg ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-4 h-4"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
      </div>

      ${this.buildSecurityRulesTableHtml(combined, contextCidr)}
    `;
  }

  buildNsgInspectorHtml(data) {
    const { nsg, vcn } = data;
    const rules = nsg.rules || [];
    const vcnName = vcn ? (vcn.display_name || vcn.name || 'VCN') : 'VCN';
    const contextCidr = vcn ? (vcn.cidr_block || 'This VNIC / VCN') : 'This VNIC / VCN';

    return `
      <!-- CARD HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3.5 mb-4">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center font-bold border border-sky-500/30 shrink-0">
            <i data-lucide="shield" class="w-5 h-5"></i>
          </div>
          <div>
            <h3 class="font-bold text-lg text-slate-950 dark:text-white leading-tight">NSG: ${nsg.display_name}</h3>
            <p class="text-sm text-slate-700 dark:text-slate-300 font-semibold mt-0.5">VCN: ${vcnName} &bull; ${rules.length} Security Rules</p>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-2 rounded-lg ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-4 h-4"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
      </div>

      ${this.buildSecurityRulesTableHtml(rules, contextCidr)}
    `;
  }

  buildVcnNsgsInspectorHtml(data) {
    const { vcn, compartment } = data;
    const nsgs = vcn.nsgs || [];
    const vcnName = vcn.display_name || vcn.name || 'VCN';

    return `
      <!-- CARD HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center font-bold border border-sky-500/30">
            <i data-lucide="shield" class="w-4 h-4"></i>
          </div>
          <div>
            <h3 class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">Network Security Groups</h3>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-medium">VCN: ${vcnName} &bull; ${nsgs.length} NSGs Configured</p>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-1 rounded-md ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <div class="space-y-2 mb-2">
        ${nsgs.length > 0 ? nsgs.map(n => `
          <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 flex items-center justify-between text-xs cursor-pointer hover:border-sky-500 transition"
            onclick="window.app.openRuleInspector('nsg', '${n.id}')">
            <div>
              <div class="font-semibold text-slate-950 dark:text-white flex items-center gap-1.5">
                <i data-lucide="shield" class="w-3.5 h-3.5 text-sky-500"></i>
                <span>${n.display_name}</span>
              </div>
              <div class="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">${(n.rules || []).length} security rules</div>
            </div>
            <span class="px-2.5 py-1 rounded-md bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-100 border border-sky-400 dark:border-sky-600 text-xs font-semibold">Inspect &rarr;</span>
          </div>
        `).join('') : '<div class="text-xs text-slate-600 dark:text-slate-400 italic py-2">No NSGs configured in this VCN.</div>'}
      </div>
    `;
  }

  buildWorkloadInspectorHtml(data) {
    const { resource, subnet, vcn, compartment } = data;
    const vnic = resource.primary_vnic || {};
    const chain = resource.flow_chain || {};
    const nsgs = vnic.nsgs || [];
    const secLists = subnet.security_lists || [];
    const routeRules = (subnet.route_table && subnet.route_table.rules) ? subnet.route_table.rules : [];

    const isRunning = resource.state === 'RUNNING';
    const stateBadge = isRunning
      ? '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-400 dark:border-emerald-700">RUNNING</span>'
      : `<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200 border border-amber-400 dark:border-amber-700">${resource.state}</span>`;

    const workloadKind = resource.workload_type || (resource.kind === 'DATABASE' ? 'DATABASE' : (resource.kind === 'LOAD_BALANCER' ? 'LOAD BALANCER' : 'VM INSTANCE'));

    // NSG Rules HTML
    let nsgRulesHtml = '';
    if (nsgs.length > 0) {
      nsgRulesHtml = nsgs.map(n => `
        <div class="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 mb-2">
          <div class="font-semibold text-xs text-sky-700 dark:text-sky-400 mb-1 flex items-center justify-between">
            <span>NSG: ${n.display_name}</span>
            <span class="text-xs font-mono text-slate-600 dark:text-slate-300">${(n.rules || []).length} rules</span>
          </div>
          ${(n.rules || []).map(r => `
            <div class="text-xs font-mono flex items-center justify-between text-slate-800 dark:text-slate-200 py-0.5">
              <span>${r.direction} ${r.protocol} [${r.ports || 'All'}]</span>
              <span class="text-slate-700 dark:text-slate-300 font-semibold truncate max-w-[150px]">${r.cidr}</span>
            </div>
          `).join('')}
        </div>
      `).join('');
    } else {
      nsgRulesHtml = '<div class="text-slate-600 dark:text-slate-400 italic text-xs py-1">No NSGs attached directly to VNIC (Default Subnet Security Lists apply)</div>';
    }

    // Security Lists HTML
    let slRulesHtml = '';
    if (secLists.length > 0) {
      slRulesHtml = secLists.map(sl => `
        <div class="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 mb-2">
          <div class="font-semibold text-xs text-emerald-700 dark:text-emerald-400 mb-1 flex items-center justify-between">
            <span>Security List: ${sl.display_name}</span>
            <span class="text-xs font-mono text-slate-600 dark:text-slate-300">${sl.ingress_count || (sl.ingress_rules || []).length} in / ${sl.egress_count || (sl.egress_rules || []).length} out</span>
          </div>
          ${(sl.ingress_rules || []).slice(0, 3).map(r => `
            <div class="text-xs font-mono flex items-center justify-between text-slate-800 dark:text-slate-200 py-0.5">
              <span>IN ${r.protocol} [${r.ports || 'All'}]</span>
              <span class="text-slate-700 dark:text-slate-300 font-semibold truncate max-w-[150px]">${r.cidr}</span>
            </div>
          `).join('')}
        </div>
      `).join('');
    }

    // Route Rules HTML (Zero Raw OCIDs)
    let routeRulesHtml = '';
    if (routeRules.length > 0) {
      routeRulesHtml = routeRules.map(r => {
        const targetLabel = this.resolveEntityName(r.network_entity_id);
        return `
          <div class="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 mb-1.5 text-xs">
            <div class="flex items-center justify-between font-semibold">
              <span class="text-emerald-600 dark:text-emerald-400 font-mono">${r.destination}</span>
              <span class="text-sky-600 dark:text-sky-400 font-medium">${r.target_type}</span>
            </div>
            <div class="text-xs text-slate-800 dark:text-slate-200 mt-1 flex items-center gap-1.5">
              <i data-lucide="network" class="w-3.5 h-3.5 text-sky-500 shrink-0"></i>
              <span>Target: <strong class="text-slate-950 dark:text-white font-semibold">${targetLabel}</strong></span>
            </div>
          </div>
        `;
      }).join('');
    }

    return `
      <!-- CARD HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center font-bold border border-violet-500/30">
            <i data-lucide="server" class="w-4 h-4"></i>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h3 class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">${resource.name}</h3>
              <span class="px-2 py-0.5 text-xs font-medium rounded bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-200 border border-violet-400 dark:border-violet-700">${workloadKind}</span>
              ${stateBadge}
            </div>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-medium mt-0.5">${resource.shape || 'Standard'} &bull; ${compartment.name}</p>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-1 rounded-md ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <!-- END-TO-END VISUAL TRAFFIC CHAIN -->
      <div class="p-3 rounded-xl bg-gradient-to-r from-emerald-500/10 via-sky-500/10 to-indigo-500/10 border border-emerald-500/30 mb-3">
        <div class="font-semibold text-xs uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-2 flex items-center gap-1.5">
          <i data-lucide="route" class="w-3.5 h-3.5"></i>
          <span>End-to-End Visual Traffic Flow Chain</span>
        </div>
        <div class="flex items-center gap-1 text-xs font-semibold flex-wrap">
          <span class="px-2 py-0.5 rounded bg-violet-100 dark:bg-violet-950 text-violet-950 dark:text-violet-200 border border-violet-300 dark:border-violet-700">
            VNIC: ${chain.source_vnic_ip || (resource.private_ips || [])[0] || 'Private IP'}
          </span>
          <span class="text-slate-500">&rarr;</span>
          <span class="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-950 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700">
            Subnet: ${chain.subnet_cidr || subnet.cidr_block}
          </span>
          <span class="text-slate-500">&rarr;</span>
          <span class="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-950 dark:text-sky-200 border border-sky-300 dark:border-sky-700">
            Route: ${chain.next_hop_destination || '0.0.0.0/0'}
          </span>
          <span class="text-slate-500">&rarr;</span>
          <span class="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
            ${chain.target_gateway_name || 'Gateway'}
          </span>
        </div>
      </div>

      <!-- VNIC & IP DETAILS -->
      <div class="space-y-2 mb-3">
        <div class="grid grid-cols-2 gap-2 text-xs">
          <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <span class="text-[10px] text-slate-700 dark:text-slate-300 block font-semibold uppercase">Private IP</span>
            <span class="font-bold font-mono text-emerald-600 dark:text-emerald-400 text-sm">${vnic.private_ip || (resource.private_ips || [])[0] || 'None'}</span>
          </div>
          <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <span class="text-[10px] text-sky-700 dark:text-sky-300 block font-semibold uppercase flex items-center gap-1">
              <i data-lucide="globe" class="w-3 h-3"></i> Floating / Public IP
            </span>
            <span class="font-bold font-mono text-sky-600 dark:text-sky-400 text-sm">${vnic.public_ip || (resource.public_ips || [])[0] || 'No Public IP'}</span>
          </div>
        </div>
        <div class="text-xs text-slate-700 dark:text-slate-300 font-medium space-y-0.5">
          <div>MAC Address: <strong class="text-slate-900 dark:text-white font-mono">${vnic.mac_address || 'Virtual Interface'}</strong></div>
          <div>Lifecycle State: <strong class="${resource.state === 'RUNNING' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}">${resource.state}</strong></div>
        </div>
      </div>

      <!-- ATTACHED NSGs & SECURITY RULES -->
      <div class="space-y-3">
        <div>
          <div class="font-semibold text-xs uppercase tracking-wider text-sky-600 dark:text-sky-400 mb-1.5 flex items-center gap-1">
            <i data-lucide="shield" class="w-3.5 h-3.5 text-sky-500"></i>
            <span>Attached Network Security Groups (NSGs)</span>
          </div>
          ${nsgRulesHtml}
        </div>

        <div>
          <div class="font-semibold text-xs uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1.5 flex items-center gap-1">
            <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-500"></i>
            <span>Subnet Security Lists (SLs)</span>
          </div>
          ${slRulesHtml}
        </div>

        <div>
          <div class="font-semibold text-xs uppercase tracking-wider text-amber-600 dark:text-amber-400 mb-1.5 flex items-center gap-1">
            <i data-lucide="compass" class="w-3.5 h-3.5 text-amber-500"></i>
            <span>Subnet Route Table Rules</span>
          </div>
          ${routeRulesHtml}
        </div>
      </div>
    `;
  }

  buildSubnetInspectorHtml(data) {
    const { subnet, vcn, compartment } = data;
    const secLists = subnet.security_lists || [];
    const routeRules = (subnet.route_table && subnet.route_table.rules) ? subnet.route_table.rules : [];
    const isPublic = !subnet.prohibit_public_ip_on_vnic;
    const resources = subnet.resources || [];
    const vcnName = vcn ? (vcn.display_name || vcn.name || 'VCN') : 'VCN';

    return `
      <!-- SUBNET INSPECTOR HEADER -->
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl ${isPublic ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-sky-500/15 text-sky-600 dark:text-sky-400'} flex items-center justify-center font-bold border border-current">
            <i data-lucide="network" class="w-4 h-4"></i>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h3 class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">${subnet.display_name}</h3>
              <span class="px-2 py-0.5 text-xs font-semibold rounded ${isPublic ? 'bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-400' : 'bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-200 border border-sky-400'}">
                ${isPublic ? 'PUBLIC SUBNET' : 'PRIVATE SUBNET'}
              </span>
            </div>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-medium mt-0.5">${subnet.cidr_block} &bull; VCN: ${vcnName}</p>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-1 rounded-md ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <!-- ATTACHED WORKLOADS / VNICS -->
      <div class="mb-3">
        <div class="font-semibold text-xs uppercase tracking-wider text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1">
          <i data-lucide="cpu" class="w-3.5 h-3.5 text-violet-500"></i>
          <span>Attached Compute Workloads (${resources.length})</span>
        </div>
        ${resources.length > 0 ? resources.map(r => `
          <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 text-xs mb-1.5 flex items-center justify-between">
            <div>
              <span class="font-semibold text-slate-950 dark:text-white">${r.name}</span>
              <span class="text-xs font-mono text-slate-700 dark:text-slate-300 block">${(r.private_ips || []).join(', ')} ${(r.public_ips || []).length > 0 ? '| Public: ' + r.public_ips.join(', ') : ''}</span>
            </div>
            <span class="px-2 py-0.5 rounded text-xs font-semibold bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-200 border border-violet-400">${r.state}</span>
          </div>
        `).join('') : '<div class="text-xs text-slate-600 dark:text-slate-400 italic">No compute workloads attached to this subnet</div>'}
      </div>

      <!-- ROUTE RULES (Zero Raw OCIDs) -->
      <div class="space-y-2 mb-3">
        <div class="font-semibold text-xs uppercase tracking-wider text-amber-600 dark:text-amber-400 flex items-center gap-1">
          <i data-lucide="compass" class="w-3.5 h-3.5 text-amber-500"></i>
          <span>Attached Route Table: ${subnet.route_table ? subnet.route_table.display_name : 'Default'}</span>
        </div>
        ${routeRules.map(r => {
          const targetName = this.resolveEntityName(r.network_entity_id);
          return `
            <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 text-xs">
              <div class="flex items-center justify-between font-semibold">
                <span class="text-emerald-600 dark:text-emerald-400 font-mono">${r.destination}</span>
                <span class="text-sky-600 dark:text-sky-400 font-medium">${r.target_type}</span>
              </div>
              <div class="text-xs text-slate-800 dark:text-slate-200 mt-1 flex items-center gap-1.5">
                <i data-lucide="network" class="w-3.5 h-3.5 text-sky-500 shrink-0"></i>
                <span>Target: <strong class="text-slate-950 dark:text-white font-semibold">${targetName}</strong></span>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <!-- SECURITY LISTS -->
      <div class="space-y-2">
        <div class="font-semibold text-xs uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
          <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-500"></i>
          <span>Security Lists (${secLists.length})</span>
        </div>
        ${secLists.map(sl => `
          <div class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 text-xs">
            <div class="font-semibold text-slate-950 dark:text-white mb-0.5">${sl.display_name}</div>
            <div class="flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300 font-medium">
              <span>Ingress: <strong>${sl.ingress_count || (sl.ingress_rules || []).length} rules</strong></span>
              <span>Egress: <strong>${sl.egress_count || (sl.egress_rules || []).length} rules</strong></span>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  buildGatewayInspectorHtml(data) {
    const { gateway, vcn, compartment } = data;
    let typeName = 'Gateway';
    let detailsHtml = '';

    if (gateway.gateway_type === 'internet_gateways') {
      typeName = 'Internet Gateway (IGW)';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs space-y-1">
          <div class="font-semibold text-red-600 dark:text-red-400">Public Internet Access Point</div>
          <p class="text-slate-800 dark:text-slate-200">Provides direct bi-directional internet routing for public subnets and floating public IPs.</p>
          <div class="mt-2 text-slate-700 dark:text-slate-300 font-medium">Status: <strong class="text-emerald-600 dark:text-emerald-400">${gateway.lifecycle_state || 'AVAILABLE'}</strong> (Traffic: ${gateway.is_enabled !== false ? 'ENABLED' : 'DISABLED'})</div>
        </div>
      `;
    } else if (gateway.gateway_type === 'nat_gateways') {
      typeName = 'NAT Gateway';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-xs space-y-1">
          <div class="font-semibold text-cyan-600 dark:text-cyan-400">Outbound-Only NAT Gateway</div>
          <div class="font-mono text-xs">NAT Public IP: <strong class="text-cyan-700 dark:text-cyan-300 font-semibold select-all">${gateway.nat_ip || 'Assigned by OCI'}</strong></div>
          <p class="text-slate-800 dark:text-slate-200">Permits outbound internet access for private subnets while completely blocking inbound unsolicited traffic.</p>
          <div class="mt-2 text-slate-700 dark:text-slate-300 font-medium">Block Traffic: <strong>${gateway.block_traffic ? 'TRUE' : 'FALSE'}</strong></div>
        </div>
      `;
    } else if (gateway.gateway_type === 'service_gateways') {
      typeName = 'Service Gateway (SGW)';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-1">
          <div class="font-semibold text-amber-600 dark:text-amber-400">Oracle Services Network (OSN) Private Gateway</div>
          <p class="text-slate-800 dark:text-slate-200">Provides direct private backbone connectivity to OCI Object Storage, Streaming, and Autonomous DB without traversing the public internet.</p>
          <div class="mt-2 text-slate-700 dark:text-slate-300 font-medium">Services Attached: <strong class="text-amber-700 dark:text-amber-300 font-semibold">All Services in Oracle Services Network</strong></div>
        </div>
      `;
    } else if (gateway.gateway_type === 'local_peering_gateways') {
      typeName = 'Local Peering Gateway (LPG)';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/30 text-xs space-y-1">
          <div class="font-semibold text-purple-600 dark:text-purple-400">Intra-Tenancy VCN Peering Gateway</div>
          <div class="text-xs space-y-1">
            <div>Peering Status: <strong class="text-purple-600 dark:text-purple-300 font-semibold">${gateway.peering_status || 'PEERED'}</strong></div>
            <div>Peer VCN / Target: <strong class="text-slate-950 dark:text-white font-semibold select-all">${gateway.peer_id ? this.resolveEntityName(gateway.peer_id) : 'Connected Peer'}</strong></div>
          </div>
        </div>
      `;
    } else if (gateway.gateway_type === 'drgs' || gateway.gateway_type === 'drg_attachments') {
      typeName = 'Dynamic Routing Gateway (DRG)';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-xs space-y-1">
          <div class="font-semibold text-indigo-600 dark:text-indigo-400">DRG Virtual Transit Router Attachment</div>
          <p class="text-slate-800 dark:text-slate-200">Provides hub-and-spoke multi-VCN transit, IPSec VPN, and FastConnect hybrid on-premises connectivity.</p>
          <div class="mt-2 text-slate-700 dark:text-slate-300 space-y-1">
            <div>Attachment Name: <strong class="text-indigo-700 dark:text-indigo-300 font-semibold">${gateway.display_name}</strong></div>
            <div>Attached VCN: <strong class="text-slate-950 dark:text-white font-semibold">${vcn ? vcn.display_name : 'Compartment Hub'}</strong></div>
          </div>
        </div>
      `;
    } else if (gateway.gateway_type === 'ipsec_connections') {
      typeName = 'IPSec VPN Connection';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs space-y-1">
          <div class="font-semibold text-rose-600 dark:text-rose-400">Site-to-Site IPSec VPN Tunnel</div>
          <div class="text-xs space-y-1">
            <div>CPE Device: <strong class="text-slate-950 dark:text-white font-semibold">${gateway.cpe_display_name || 'Customer Premises Equipment'}</strong></div>
            <div>Transit DRG: <strong class="text-indigo-700 dark:text-indigo-300 font-semibold">${gateway.drg_display_name || 'Attached DRG'}</strong></div>
            <div>Status: <strong class="text-emerald-600 dark:text-emerald-400 font-semibold">AVAILABLE</strong></div>
          </div>
        </div>
      `;
    } else if (gateway.gateway_type === 'fastconnect_circuits') {
      typeName = 'FastConnect Virtual Circuit';
      detailsHtml = `
        <div class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs space-y-1">
          <div class="font-semibold text-emerald-600 dark:text-emerald-400">Dedicated Low-Latency FastConnect Circuit</div>
          <div class="text-xs space-y-1">
            <div>Bandwidth: <strong class="text-emerald-700 dark:text-emerald-300 font-semibold">${gateway.bandwidth_shape_name || '1 Gbps'}</strong></div>
            <div>Status: <strong class="text-emerald-600 dark:text-emerald-400 font-semibold">PROVISIONED</strong></div>
          </div>
        </div>
      `;
    }

    return `
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center font-bold border border-sky-500/30">
            <i data-lucide="globe" class="w-4 h-4"></i>
          </div>
          <div>
            <h3 class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">${gateway.display_name}</h3>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-medium">${typeName} ${vcn ? '&bull; VCN: ' + vcn.display_name : ''}</p>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-1 rounded-md ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <div class="space-y-3 text-xs">
        ${detailsHtml}
      </div>
    `;
  }

  buildVcnInspectorHtml(data) {
    const { vcn, compartment } = data;
    return `
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center font-bold border border-sky-500/30">
            <i data-lucide="cloud" class="w-4 h-4"></i>
          </div>
          <div>
            <h3 class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">${vcn.display_name}</h3>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-medium">${vcn.cidr_block} &bull; ${compartment ? compartment.name : 'Tenancy'}</p>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-1 rounded-md ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <div class="space-y-2 text-xs">
        <div><span class="text-slate-700 dark:text-slate-300 font-semibold block uppercase text-[10px]">Primary IPv4 CIDR</span><span class="font-mono font-bold text-sky-600 dark:text-sky-400 text-sm">${vcn.cidr_block}</span></div>
        <div><span class="text-slate-700 dark:text-slate-300 font-semibold block uppercase text-[10px]">Subnets Configured</span><span class="font-semibold text-emerald-700 dark:text-emerald-300">${(vcn.subnets || []).length} Subnets</span></div>
        <div><span class="text-slate-700 dark:text-slate-300 font-semibold block uppercase text-[10px]">Gateways Attached</span><span class="font-semibold text-amber-700 dark:text-amber-300">${(vcn.gateways || []).length} Gateways</span></div>
        <div><span class="text-slate-700 dark:text-slate-300 font-semibold block uppercase text-[10px]">Route Tables</span><span class="font-semibold text-slate-900 dark:text-white">${(vcn.route_tables || []).length} Tables</span></div>
        <div><span class="text-slate-700 dark:text-slate-300 font-semibold block uppercase text-[10px]">Security Lists</span><span class="font-semibold text-slate-900 dark:text-white">${(vcn.security_lists || []).length} Lists</span></div>
      </div>
    `;
  }

  buildDrgInspectorHtml(data) {
    const { drg, compartment } = data;
    const attachments = drg.attachments || [];
    const routeTables = drg.route_tables || [];

    const attsHtml = attachments.length > 0
      ? attachments.map(a => `
        <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-indigo-200 dark:border-indigo-900/60 flex items-center justify-between text-xs">
          <div>
            <div class="font-semibold text-slate-950 dark:text-white">${a.display_name || 'VCN Attachment'}</div>
            <div class="text-xs text-indigo-600 dark:text-indigo-400 font-mono mt-0.5">${a.vcn_display_name ? 'Attached VCN: ' + a.vcn_display_name : 'VCN Transit Link'}</div>
          </div>
          <span class="px-2 py-0.5 rounded text-xs font-semibold bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-400">ATTACHED</span>
        </div>
      `).join('')
      : '<div class="text-slate-600 dark:text-slate-400 italic text-xs py-1">No active VCN attachments configured.</div>';

    const rtsHtml = routeTables.length > 0
      ? routeTables.map(rt => `
        <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 space-y-1.5 text-xs">
          <div class="flex items-center justify-between font-semibold text-slate-950 dark:text-white">
            <span>${rt.display_name}</span>
            <span class="text-xs font-mono text-indigo-600 dark:text-indigo-400 font-semibold">${(rt.rules || []).length} rules</span>
          </div>
          <div class="space-y-1">
            ${(rt.rules || []).map(r => `
              <div class="p-1.5 rounded-lg bg-white dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-mono">
                <span class="text-emerald-600 dark:text-emerald-400 font-bold">${r.destination}</span>
                <span class="text-slate-700 dark:text-slate-300">${r.next_hop_drg_attachment_id ? 'VCN Transit' : 'Propagated'}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `).join('')
      : '<div class="text-slate-600 dark:text-slate-400 italic text-xs py-1">No DRG route tables found.</div>';

    return `
      <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold border border-indigo-500/30">
            <i data-lucide="network" class="w-4 h-4"></i>
          </div>
          <div>
            <h3 class="font-semibold text-sm text-slate-950 dark:text-white leading-tight">${drg.display_name}</h3>
            <p class="text-xs text-slate-700 dark:text-slate-300 font-medium">Dynamic Routing Gateway &bull; Compartment: ${compartment ? compartment.name : 'Root'}</p>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button id="btn-pin-inspector" onclick="window.hoverInspector.togglePin()" title="Pin this popup" 
            class="p-1 rounded-md ${this.isPinned ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            <i data-lucide="pin" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="window.hoverInspector.hideCard()" class="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <div class="space-y-3.5 text-xs">
        <div>
          <div class="font-semibold text-xs uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-2 flex items-center gap-1.5">
            <i data-lucide="cloud" class="w-3.5 h-3.5 text-indigo-500"></i>
            <span>VCN Attachments (${attachments.length})</span>
          </div>
          <div class="space-y-1.5">${attsHtml}</div>
        </div>

        <div>
          <div class="font-semibold text-xs uppercase tracking-wider text-amber-600 dark:text-amber-400 mb-2 flex items-center gap-1.5">
            <i data-lucide="compass" class="w-3.5 h-3.5 text-amber-500"></i>
            <span>DRG Route Tables (${routeTables.length})</span>
          </div>
          <div class="space-y-2">${rtsHtml}</div>
        </div>
      </div>
    `;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.hoverInspector = new HoverInspector();
});
