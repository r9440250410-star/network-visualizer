/**
 * Interactive Visualizer with Live Traffic Chains, Draggable Nodes,
 * Floating IP & Workload Badges, and Real-Time Dynamic Flow Connections.
 */

class OCIVisualizer {
  constructor(canvasContainerId, canvasWorldId, svgLayerId) {
    this.container = document.getElementById(canvasContainerId);
    this.world = document.getElementById(canvasWorldId);
    this.svg = document.getElementById(svgLayerId);
    this.grid = document.getElementById('compartment-grid');

    // Pan & Zoom
    this.scale = 0.9;
    this.panX = 50;
    this.panY = 30;
    this.isPanning = false;
    this.panStartX = 0;
    this.panStartY = 0;

    // Node Dragging
    this.draggedElement = null;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.nodeInitialX = 0;
    this.nodeInitialY = 0;
    this.draggedCurveKey = null;
    this.curveInitialX = 0;
    this.curveInitialY = 0;
    this.customPositions = {};

    // Active Highlighted Chain
    this.activeChain = null; // { resId, subId, gatewayId }

    this.topology = null;
    this.activeCompartmentId = 'ALL';
    this.colorTheme = localStorage.getItem('visualizer_color_theme') || 'vibrant';

    window.visualizer = this;

    this.initEvents();
  }

  initEvents() {
    const themeBtn = document.getElementById('btn-toggle-color-theme');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        this.toggleColorTheme();
      });
      this.updateThemeButtonLabel();
    }

    // 4-Second Mouse Hover Inspector: quiet, zero countdown, zero loading indicator
    let hoverTimer = null;
    let currentHoverTarget = null;

    this.container.addEventListener('mouseover', (e) => {
      const inspectable = e.target.closest('.resource-card, .gateway-node, .vcn-spoke-card, .centralized-drg-hub, .route-table-badge');
      if (!inspectable || inspectable === currentHoverTarget) return;

      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      currentHoverTarget = inspectable;

      hoverTimer = setTimeout(() => {
        if (this.isPanning || this.draggedElement) return;
        this.quietInspect(inspectable);
      }, 4000);
    });

    this.container.addEventListener('mouseout', (e) => {
      const inspectable = e.target.closest('.resource-card, .gateway-node, .vcn-spoke-card, .centralized-drg-hub, .route-table-badge');
      if (inspectable && inspectable === currentHoverTarget) {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        currentHoverTarget = null;
      }
    });

    this.container.addEventListener('mousedown', (e) => {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      currentHoverTarget = null;

      // 0. Allow native CSS resizing on Load Balancer & Backend resizable borders (bottom-right 20px corner)
      const resizable = e.target.closest('.lb-resizable');
      if (resizable) {
        const r = resizable.getBoundingClientRect();
        if (r.right - e.clientX <= 20 && r.bottom - e.clientY <= 20) {
          e.stopPropagation();
          return;
        }
      }

      // 1. Allow dragging DRG Transit Flow curve via attachment label pill
      const pill = e.target.closest('.attachment-label-pill');
      if (pill) {
        const edgeKey = pill.getAttribute('data-edge-key');
        if (edgeKey) {
          e.stopPropagation();
          this.startCurveDrag(edgeKey, e.clientX, e.clientY);
          return;
        }
      }

      // 2. Allow dragging VCN node via Drag VCN badge, header zone, or VCN body
      const vcnHandle = e.target.closest('.drag-handle-vcn, .drag-handle-badge, .drag-handle, .vcn-drag-header');
      if (vcnHandle) {
        const vcnNode = vcnHandle.closest('.vcn-spoke-card, .draggable-node');
        if (vcnNode) {
          e.stopPropagation();
          e.preventDefault();
          this.startNodeDrag(vcnNode, e.clientX, e.clientY);
          return;
        }
      }

      // 3. Check for Subnet, Resource, or Gateway handles
      const handle = e.target.closest('.drag-handle-subnet, .drag-handle-resource, .drag-handle-gw, .gateway-node');
      if (handle) {
        const node = handle.closest('.draggable-node, .resource-card, .gateway-node');
        if (node) {
          e.stopPropagation();
          e.preventDefault();
          this.startNodeDrag(node, e.clientX, e.clientY);
          return;
        }
      }

      // 4. Allow dragging VCN by clicking directly on the VCN card itself (outside child subnets, gateways, route tables, buttons, inputs)
      const vcnCard = e.target.closest('.vcn-spoke-card');
      if (vcnCard && !e.target.closest('.subnet-card, [id^="subnet-"], .gateway-node, .route-table-badge, button, input, select, a, .resource-card')) {
        e.stopPropagation();
        e.preventDefault();
        this.startNodeDrag(vcnCard, e.clientX, e.clientY);
        return;
      }

      if (e.target.closest('button, select, input, .no-drag')) return;

      this.isPanning = true;
      this.panStartX = e.clientX - this.panX;
      this.panStartY = e.clientY - this.panY;
    });

    // Double click on attachment curve pill snaps it back to default clean route
    this.container.addEventListener('dblclick', (e) => {
      const pill = e.target.closest('.attachment-label-pill');
      if (pill) {
        const edgeKey = pill.getAttribute('data-edge-key');
        if (edgeKey && this.customPositions[edgeKey]) {
          e.stopPropagation();
          delete this.customPositions[edgeKey];
          this.renderEdges();
          this.persistPositions();
        }
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (this.draggedCurveKey) {
        const dx = (e.clientX - this.dragStartX) / this.scale;
        const dy = (e.clientY - this.dragStartY) / this.scale;
        const newX = this.curveInitialX + dx;
        const newY = this.curveInitialY + dy;
        this.customPositions[this.draggedCurveKey] = { x: newX, y: newY };
        if (!this._edgeRafPending) {
          this._edgeRafPending = true;
          requestAnimationFrame(() => {
            this.renderEdges();
            this._edgeRafPending = false;
          });
        }
        return;
      }

      if (this.draggedElement) {
        const dx = (e.clientX - this.dragStartX) / this.scale;
        const dy = (e.clientY - this.dragStartY) / this.scale;
        let newX = this.nodeInitialX + dx;
        let newY = this.nodeInitialY + dy;

        if (Math.hypot(dx, dy) > 3) {
          this.dragHasMoved = true;
        }

        // Bounded constraint for VNIC cards inside subnet
        if (this.draggedElement.classList.contains('resource-card')) {
          const parentSub = this.draggedElement.closest('[id^="subnet-"]');
          if (parentSub) {
            const subRect = parentSub.getBoundingClientRect();
            const elemRect = this.draggedElement.getBoundingClientRect();
            const maxDeltaX = (subRect.width - elemRect.width) / (1.5 * this.scale);
            const maxDeltaY = (subRect.height - elemRect.height) / (1.5 * this.scale);
            newX = this.nodeInitialX + Math.max(-maxDeltaX, Math.min(maxDeltaX, dx));
            newY = this.nodeInitialY + Math.max(-maxDeltaY, Math.min(maxDeltaY, dy));
          }
        } else if (this.draggedElement.classList.contains('gateway-node')) {
          // Bounded constraint for Gateway/Attachment amber boxes inside VCN (Snap 2 requirement)
          const parentVcn = this.draggedElement.closest('.vcn-spoke-card');
          if (parentVcn) {
            const vcnRect = parentVcn.getBoundingClientRect();
            const elemRect = this.draggedElement.getBoundingClientRect();
            const maxDeltaX = (vcnRect.width - elemRect.width) / (1.1 * this.scale);
            const maxDeltaY = (vcnRect.height - elemRect.height) / (1.2 * this.scale);
            newX = this.nodeInitialX + Math.max(-maxDeltaX, Math.min(maxDeltaX, dx));
            newY = this.nodeInitialY + Math.max(-10, Math.min(maxDeltaY, dy));
          }
        }

        this.draggedElement.style.transform = `translate(${newX}px, ${newY}px)`;
        this.customPositions[this.draggedElement.id] = { x: newX, y: newY };

        // Buttery smooth edge update using requestAnimationFrame (zero lag, no layout thrashing)
        if (!this._edgeRafPending) {
          this._edgeRafPending = true;
          requestAnimationFrame(() => {
            this.renderEdges();
            this._edgeRafPending = false;
          });
        }
        return;
      }

      if (this.isPanning) {
        this.panX = e.clientX - this.panStartX;
        this.panY = e.clientY - this.panStartY;
        this.updateTransform();
      }
    });

    window.addEventListener('mouseup', () => {
      let moved = false;
      if (this.draggedCurveKey) {
        this.draggedCurveKey = null;
        moved = true;
      }
      if (this.draggedElement) {
        if (this.dragHasMoved) {
          this._justDragged = true;
          setTimeout(() => { this._justDragged = false; }, 250);
        }
        this.draggedElement.classList.remove('is-dragging');
        this.draggedElement = null;
        moved = true;
      }
      this.isPanning = false;

      if (moved) {
        this.renderEdges();
        this.persistPositions();

        // UI micro-refresh settlement: guarantees instant crisp alignment after any movement
        requestAnimationFrame(() => {
          this.renderEdges();
        });
        setTimeout(() => {
          this.renderEdges();
        }, 50);
      }
    });

    this.container.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      this.zoomAtPoint(factor, e.clientX, e.clientY);
    }, { passive: false });
  }

  startCurveDrag(edgeKey, clientX, clientY) {
    this.draggedCurveKey = edgeKey;
    this.dragStartX = clientX;
    this.dragStartY = clientY;
    const curPos = this.customPositions[edgeKey] || { x: 0, y: 0 };
    this.curveInitialX = curPos.x;
    this.curveInitialY = curPos.y;
  }

  startNodeDrag(node, clientX, clientY) {
    this.draggedElement = node;
    this.dragStartX = clientX;
    this.dragStartY = clientY;
    this.dragHasMoved = false;

    const curPos = this.customPositions[node.id] || { x: 0, y: 0 };
    this.nodeInitialX = curPos.x;
    this.nodeInitialY = curPos.y;

    node.classList.add('is-dragging');
  }

  zoomAtPoint(factor, clientX, clientY) {
    const rect = this.container.getBoundingClientRect();
    const mouseX = clientX - rect.left;
    const mouseY = clientY - rect.top;

    const newScale = Math.min(Math.max(this.scale * factor, 0.25), 2.5);
    if (newScale === this.scale) return;

    this.panX = mouseX - (mouseX - this.panX) * (newScale / this.scale);
    this.panY = mouseY - (mouseY - this.panY) * (newScale / this.scale);
    this.scale = newScale;

    this.updateTransform();
  }

  zoomIn() {
    const rect = this.container.getBoundingClientRect();
    this.zoomAtPoint(1.2, rect.width / 2, rect.height / 2);
  }

  zoomOut() {
    const rect = this.container.getBoundingClientRect();
    this.zoomAtPoint(0.8, rect.width / 2, rect.height / 2);
  }

  resetZoom() {
    this.scale = 0.95;
    this.panX = 50;
    this.panY = 30;
    this.updateTransform();
  }

  toggleColorTheme() {
    const modes = ['vibrant', 'sky', 'template'];
    const curIdx = modes.indexOf(this.colorTheme || 'vibrant');
    const nextIdx = (curIdx + 1) % modes.length;
    this.colorTheme = modes[nextIdx];
    localStorage.setItem('visualizer_color_theme', this.colorTheme);
    this.updateThemeButtonLabel();
    if (this.topology) {
      this.render();
    }
  }

  updateThemeButtonLabel() {
    const labelEl = document.getElementById('color-theme-label');
    if (!labelEl) return;
    if (this.colorTheme === 'vibrant') {
      labelEl.innerText = 'Theme: Vibrant';
    } else if (this.colorTheme === 'sky') {
      labelEl.innerText = 'Theme: Sky Blue';
    } else {
      labelEl.innerText = 'Theme: Template';
    }
  }

  quietInspect(el) {
    if (!el || !window.app) return;
    if (el.classList.contains('resource-card')) {
      const id = el.id.replace('res-', '');
      if (id) window.app.inspectEntity('resource', id);
    } else if (el.classList.contains('gateway-node')) {
      const id = el.id.replace('gw-', '');
      if (id) window.app.inspectEntity('gateway', id);
    } else if (el.classList.contains('vcn-spoke-card')) {
      const id = el.getAttribute('data-vcn-id');
      if (id) window.app.inspectEntity('vcn', id);
    } else if (el.classList.contains('centralized-drg-hub')) {
      const id = el.getAttribute('data-drg-id');
      if (id) window.app.inspectEntity('drg', id);
    } else if (el.classList.contains('route-table-badge')) {
      const id = el.id.replace('rt-', '');
      if (id && id !== 'default') {
        if (window.hoverInspector) {
          window.hoverInspector.showImmediate('route_table', id, el);
        } else {
          window.app.openRuleInspector('route_table', id);
        }
      }
    }
  }

  lineIntersectsBox(x1, y1, x2, y2, bx1, by1, bx2, by2) {
    if ((x1 >= bx1 && x1 <= bx2 && y1 >= by1 && y1 <= by2) ||
        (x2 >= bx1 && x2 <= bx2 && y2 >= by1 && y2 <= by2)) {
      return true;
    }
    return this.segmentsIntersect(x1, y1, x2, y2, bx1, by1, bx2, by1) ||
           this.segmentsIntersect(x1, y1, x2, y2, bx1, by2, bx2, by2) ||
           this.segmentsIntersect(x1, y1, x2, y2, bx1, by1, bx1, by2) ||
           this.segmentsIntersect(x1, y1, x2, y2, bx2, by1, bx2, by2);
  }

  segmentsIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
    const ccw = (ax, ay, bx, by, cx, cy) => (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
    return (ccw(x1, y1, x3, y3, x4, y4) !== ccw(x2, y2, x3, y3, x4, y4)) &&
           (ccw(x1, y1, x2, y2, x3, y3) !== ccw(x1, y1, x2, y2, x4, y4));
  }

  resetLayout() {
    this.customPositions = {};
    document.querySelectorAll('.draggable-node, .resource-card').forEach(el => {
      el.style.transform = 'none';
    });
    this.resetZoom();
    this.persistPositions();
    setTimeout(() => this.renderEdges(), 100);
  }

  resetVcnLayout(vcnId) {
    const vcnEl = document.getElementById(`vcn-${vcnId}`);
    if (!vcnEl) return;
    delete this.customPositions[`vcn-${vcnId}`];
    vcnEl.style.transform = 'none';

    // Reset all subnets, resources, and gateway attachments inside this VCN
    vcnEl.querySelectorAll('[id^="subnet-"]').forEach(subEl => {
      delete this.customPositions[subEl.id];
      subEl.style.transform = 'none';
      subEl.querySelectorAll('.resource-card').forEach(resEl => {
        delete this.customPositions[resEl.id];
        resEl.style.transform = 'none';
      });
    });
    vcnEl.querySelectorAll('.gateway-node').forEach(gwEl => {
      delete this.customPositions[gwEl.id];
      gwEl.style.transform = 'none';
    });

    this.persistPositions();
    setTimeout(() => this.renderEdges(), 100);
  }

  resetSubnetLayout(subId) {
    const subEl = document.getElementById(`subnet-${subId}`);
    if (!subEl) return;
    delete this.customPositions[`subnet-${subId}`];
    subEl.style.transform = 'none';

    // Reset all resources inside this subnet
    subEl.querySelectorAll('.resource-card').forEach(resEl => {
      delete this.customPositions[resEl.id];
      resEl.style.transform = 'none';
    });

    this.persistPositions();
    setTimeout(() => this.renderEdges(), 100);
  }

  setCustomPositions(positions) {
    if (positions && typeof positions === 'object') {
      this.customPositions = { ...positions };
      // Purge any individual gateway offsets so gateways stay strictly in their horizontal dock (Image 10)
      Object.keys(this.customPositions).forEach(nodeId => {
        if (nodeId.startsWith('gw-')) {
          delete this.customPositions[nodeId];
        }
      });
      Object.keys(this.customPositions).forEach(nodeId => {
        const el = document.getElementById(nodeId);
        if (el) {
          const pos = this.customPositions[nodeId];
          if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
            el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
          }
        }
      });
      setTimeout(() => this.renderEdges(), 100);
    }
  }

  persistPositions() {
    clearTimeout(this._savePosTimer);
    try {
      localStorage.setItem('oci_node_positions', JSON.stringify(this.customPositions));
    } catch (e) {}

    this._savePosTimer = setTimeout(() => {
      if (window.API && this.customPositions) {
        API.saveState({ node_positions: this.customPositions }).catch(e => {
          console.warn('Failed to auto-save node positions to store DB:', e);
        });
      }
    }, 200);
  }

  updateTransform() {
    this.world.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
    const zoomText = document.getElementById('zoom-level-text');
    if (zoomText) zoomText.innerText = `${Math.round(this.scale * 100)}%`;
    this.renderEdges();
  }

  centerOnElement(el, targetScale = null) {
    if (!el || !this.container) return;
    const containerRect = this.container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();

    if (targetScale !== null) {
      const oldScale = this.scale || 1;
      this.scale = targetScale;
      const worldCenterX = (elRect.left + elRect.width / 2 - containerRect.left - this.panX) / oldScale;
      const worldCenterY = (elRect.top + elRect.height / 2 - containerRect.top - this.panY) / oldScale;
      this.panX = (containerRect.width / 2) - worldCenterX * this.scale;
      this.panY = (containerRect.height / 2) - worldCenterY * this.scale;
    } else {
      const elCenterX = elRect.left + elRect.width / 2 - containerRect.left;
      const elCenterY = elRect.top + elRect.height / 2 - containerRect.top;
      this.panX += (containerRect.width / 2) - elCenterX;
      this.panY += (containerRect.height / 2) - elCenterY;
    }
    this.updateTransform();
  }

  // Highlight and trace an End-to-End Traffic Chain (ONLY called during validated flow tracer)
  highlightTrafficChain(configOrResId, subId = null, targetGwId = null, destId = null, isLiveTrace = false) {
    this.clearTrafficChain();

    if (typeof configOrResId === 'object' && configOrResId !== null) {
      this.activeChain = { ...configOrResId, isLiveTrace: true };
    } else {
      if (!isLiveTrace) return;
      this.activeChain = {
        sourceId: configOrResId,
        sourceSubId: subId,
        sourceGwId: targetGwId,
        destId: destId,
        isLiveTrace: true
      };
    }

    const srcId = this.activeChain.sourceId || this.activeChain.resId;
    const dstId = this.activeChain.destId;
    const srcGwId = this.activeChain.sourceGwId || this.activeChain.gatewayId;
    const dstGwId = this.activeChain.destGwId;
    const drgHubId = this.activeChain.drgId;

    if (srcId) {
      document.getElementById(`res-${srcId}`)?.classList.add('chain-highlight-node', 'ring-4', 'ring-emerald-500', 'border-emerald-500', 'shadow-xl');
      document.getElementById(`vm-port-${srcId}`)?.classList.remove('opacity-0');
    }
    if (srcGwId) {
      document.getElementById(`gw-${srcGwId}`)?.classList.add('chain-highlight-node', 'ring-2', 'ring-emerald-500', 'shadow-lg');
    }
    if (drgHubId) {
      document.getElementById(`drg-hub-${drgHubId}`)?.classList.add('chain-highlight-node', 'ring-2', 'ring-emerald-500', 'shadow-lg');
    }
    if (dstGwId) {
      document.getElementById(`gw-${dstGwId}`)?.classList.add('chain-highlight-node', 'ring-2', 'ring-emerald-500', 'shadow-lg');
    }
    if (dstId) {
      const isErr = this.activeChain.isAllowed === false || this.activeChain.isDestUnresponsive;
      const ringClass = isErr ? 'ring-rose-500' : 'ring-sky-500';
      const borderClass = isErr ? 'border-rose-500' : 'border-sky-500';
      document.getElementById(`res-${dstId}`)?.classList.add('chain-highlight-node', 'ring-4', ringClass, borderClass, 'shadow-xl');
      document.getElementById(`vm-port-${dstId}`)?.classList.remove('opacity-0');
    }

    this.renderEdges();
  }

  clearTrafficChain() {
    this.activeChain = null;
    document.querySelectorAll('.chain-highlight-node').forEach(el => {
      el.classList.remove('chain-highlight-node', 'ring-2', 'ring-4', 'ring-emerald-500', 'ring-amber-500', 'ring-rose-500', 'ring-sky-500', 'border-emerald-500', 'border-sky-500', 'border-rose-500', 'shadow-lg', 'shadow-xl');
    });
    document.querySelectorAll('.vm-top-port').forEach(el => el.classList.add('opacity-0'));
    document.querySelectorAll('.blocked-x-indicator, .vnic-status-indicator').forEach(el => el.remove());
    const existingCloud = document.getElementById('public-internet-cloud-node');
    if (existingCloud) existingCloud.remove();
    this.renderEdges();
  }

  renderTopology(topologyData, filterCompartmentId = 'ALL') {
    this.topology = topologyData;
    this.activeCompartmentId = filterCompartmentId;
    this.grid.innerHTML = '';
    this.svg.innerHTML = '';

    if (!topologyData || !topologyData.compartments || topologyData.compartments.length === 0) {
      this.grid.innerHTML = `
        <div class="text-center py-20 text-slate-400">
          <i data-lucide="cloud-off" class="w-14 h-14 mx-auto mb-3 opacity-50"></i>
          <p class="text-base font-bold">No active VCNs or compartments found in this OCI region.</p>
        </div>
      `;
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    let compartments = topologyData.compartments;
    if (filterCompartmentId !== 'ALL') {
      compartments = compartments.filter(c => c.id === filterCompartmentId);
    }

    // 1. Collect all VCNs, Central DRGs, and IPsec VPN Connections in the active scope
    const allVcns = [];
    const allDrgs = [];
    const allIpsecs = [];
    const seenDrgIds = new Set();
    const seenIpsecIds = new Set();

    compartments.forEach(comp => {
      (comp.vcns || []).forEach(v => {
        allVcns.push({ ...v, compName: comp.name });
      });
      (comp.drgs || []).forEach(d => {
        if (!seenDrgIds.has(d.id)) {
          seenDrgIds.add(d.id);
          allDrgs.push({ ...d, compName: comp.name });
        }
      });
      (comp.ipsec_connections || []).forEach(ipsec => {
        if (!seenIpsecIds.has(ipsec.id)) {
          seenIpsecIds.add(ipsec.id);
          allIpsecs.push({ ...ipsec, compName: comp.name });
        }
      });
    });

    // If specific compartment has VCNs with DRG attachments, include attached DRGs so central hub connects
    if (allDrgs.length === 0) {
      allVcns.forEach(v => {
        (v.gateways || []).forEach(g => {
          if (g.drg_id && !seenDrgIds.has(g.drg_id)) {
            topologyData.compartments?.forEach(c => {
              c.drgs?.forEach(d => {
                if (d.id === g.drg_id && !seenDrgIds.has(d.id)) {
                  seenDrgIds.add(d.id);
                  allDrgs.push({ ...d, compName: c.name });
                }
              });
            });
          }
        });
      });
    }

    // Tenancy Center Point on Infinite Canvas
    const Cx = 1650;
    const Cy = 750;

    // 2. Compute Spoke VCN Slots around the Center
    const slots = this.computeVcnSlots(allVcns.length, Cx, Cy);

    let maxRight = Cx + 600;
    let maxBottom = Cy + 600;
    slots.forEach((s, idx) => {
      const v = allVcns[idx];
      const subCount = v && v.subnets ? v.subnets.length : 0;
      const vcnCardHeight = 320 + (subCount > 0 ? (Math.ceil(subCount / 2) * 440) : 160);
      maxRight = Math.max(maxRight, s.x + 940);
      maxBottom = Math.max(maxBottom, s.y + vcnCardHeight + 160);
    });
    const boxW = Math.max(4200, maxRight + 320);
    const boxH = Math.max(3200, maxBottom + 320);

    // 3. Create Outer Tenancy Boundary Box (Red Boundary Box covering 100% of all nodes)
    const tenancyBox = document.createElement('div');
    tenancyBox.className = 'tenancy-boundary-box relative rounded-3xl border-2 border-red-500 bg-white/95 dark:bg-slate-900/40 p-8 shadow-2xl select-none';
    tenancyBox.id = 'tenancy-boundary-canvas';
    tenancyBox.style.width = `${boxW}px`;
    tenancyBox.style.minHeight = `${boxH}px`;

    const tenancy = topologyData.tenancy || {};
    const tenancyName = filterCompartmentId === 'ALL' ? (tenancy.name || 'Oracle Tenancy') : (compartments[0]?.name || 'Compartment');
    const regionName = tenancy.region || 'ap-hyderabad-1';

    tenancyBox.innerHTML = `
      <!-- TENANCY HEADER BAR (Top of Tenancy Box) -->
      <div class="flex items-center justify-between border-b border-red-500/40 pb-4 mb-6">
        <div class="flex items-center gap-3.5">
          <div class="w-10 h-10 rounded-xl bg-red-500/15 text-[#C74634] flex items-center justify-center font-bold border border-red-500/40 shadow-sm">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 231 30" class="h-4.5 w-auto" fill="#C74634">
              <path d="M99.61,19.52h15.24l-8.05-13L92,30H85.27l18-28.17a4.29,4.29,0,0,1,7-.05L128.32,30h-6.73l-3.17-5.25H103l-3.36-5.23m69.93,5.23V0.28h-5.72V27.16a2.76,2.76,0,0,0,.85,2,2.89,2.89,0,0,0,2.08.87h26l3.39-5.25H169.54M75,20.38A10,10,0,0,0,75,.28H50V30h5.71V5.54H74.65a4.81,4.81,0,0,1,0,9.62H58.54L75.6,30h8.29L72.43,20.38H75M14.88,30H32.15a14.86,14.86,0,0,0,0-29.71H14.88a14.86,14.86,0,1,0,0,29.71m16.88-5.23H15.26a9.62,9.62,0,0,1,0-19.23h16.5a9.62,9.62,0,1,1,0,19.23M140.25,30h17.63l3.34-5.23H140.64a9.62,9.62,0,1,1,0-19.23h16.75l3.38-5.25H140.25a14.86,14.86,0,1,0,0,29.71m69.87-5.23a9.62,9.62,0,0,1-9.26-7h24.42l3.36-5.24H200.86a9.61,9.61,0,0,1,9.26-7h16.76l3.35-5.25h-20.5a14.86,14.86,0,0,0,0,29.71h17.63l3.35-5.23h-20.6"/>
            </svg>
          </div>
          <div>
            <div class="flex items-center gap-2.5">
              <h2 class="text-base font-bold text-slate-900 dark:text-white">${this.escape(tenancyName)}</h2>
              <span class="px-2.5 py-0.5 rounded text-[10px] font-mono font-bold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/40">TENANCY BOUNDARY</span>
              <span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-mono">${regionName}</span>
            </div>
          </div>
        </div>

        <div class="flex items-center gap-2.5 text-xs font-semibold">
          <span class="px-3 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 flex items-center gap-1.5">
            <i data-lucide="network" class="w-3.5 h-3.5 text-indigo-500"></i>
            <span>${allDrgs.length} Central DRG Transit Hub${allDrgs.length !== 1 ? 's' : ''}</span>
          </span>
          <span class="px-3 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 flex items-center gap-1.5">
            <i data-lucide="cloud" class="w-3.5 h-3.5 text-sky-500"></i>
            <span>${allVcns.length} Spoke VCN${allVcns.length !== 1 ? 's' : ''}</span>
          </span>
        </div>
      </div>

      <!-- CANVAS CONTENT CONTAINER (Spatial Coordinates) -->
      <div id="tenancy-canvas-content" class="relative w-full h-full min-h-[1600px]"></div>
    `;

    this.grid.appendChild(tenancyBox);
    const canvasContent = tenancyBox.querySelector('#tenancy-canvas-content');

    // 4. Render Central DRG Hub(s) in the EXACT CENTER
    if (allDrgs.length === 0) {
      const centerPlaceholder = document.createElement('div');
      centerPlaceholder.id = 'drg-center-placeholder';
      centerPlaceholder.className = 'absolute p-6 rounded-3xl border-2 border-dashed border-indigo-500/40 bg-indigo-50 dark:bg-indigo-950/20 text-center text-xs text-indigo-700 dark:text-indigo-300 select-none';
      centerPlaceholder.style.left = `${Cx - 150}px`;
      centerPlaceholder.style.top = `${Cy - 100}px`;
      centerPlaceholder.style.width = '300px';
      centerPlaceholder.innerHTML = `
        <div class="w-14 h-14 rounded-full bg-indigo-500/20 text-indigo-500 flex items-center justify-center mx-auto mb-2 border border-indigo-500/40">
          <i data-lucide="network" class="w-7 h-7"></i>
        </div>
        <div class="font-bold text-sm text-slate-800 dark:text-slate-100 mb-1">Central Transit Zone</div>
        <p class="text-[11px] text-slate-500 dark:text-slate-400">No active Dynamic Routing Gateway deployed yet in this compartment.</p>
      `;
      canvasContent.appendChild(centerPlaceholder);
    } else {
      // Position DRGs symmetrically in the center zone
      const drgWidth = 280;
      const drgGap = 60;
      const totalDrgsWidth = allDrgs.length * drgWidth + (allDrgs.length - 1) * drgGap;
      const startDrgX = Cx - totalDrgsWidth / 2;

      allDrgs.forEach((drg, idx) => {
        const drgX = startDrgX + idx * (drgWidth + drgGap);
        const drgY = Cy - 130;
        const drgEl = this.createDRGHubElement(drg, drgX, drgY, idx, allDrgs.length);
        canvasContent.appendChild(drgEl);
      });
    }

    // 4b. Render OCI Site-to-Site IPsec VPN & CPE Nodes symmetrically centered directly above the Central DRG
    if (allIpsecs.length > 0) {
      const ipsecWidth = 480;
      const ipsecGap = 40;
      const totalIpsecW = allIpsecs.length * ipsecWidth + (allIpsecs.length - 1) * ipsecGap;
      const startIpsecX = Cx - totalIpsecW / 2;
      allIpsecs.forEach((ipsec, idx) => {
        const ix = startIpsecX + idx * (ipsecWidth + ipsecGap);
        const iy = Math.max(40, Cy - 470);
        const ipsecEl = this.createIpsecElement(ipsec, ix, iy);
        canvasContent.appendChild(ipsecEl);
      });
    }

    // 5. Render Surrounding VCN Boxes on the Sides (Flanks)
    allVcns.forEach((vcn, idx) => {
      const slot = slots[idx] || { x: 80, y: 100 + idx * 450, flank: 'LEFT' };
      const vcnEl = this.createVCNElement(vcn, slot.x, slot.y, slot.flank);
      canvasContent.appendChild(vcnEl);
    });

    if (window.lucide) window.lucide.createIcons();

    setTimeout(() => {
      this.renderEdges();
      this.renderLoadBalancerFlows();
      this.attachLbResizeObservers();
    }, 150);
  }

  computeVcnSlots(count, cx, cy) {
    if (count === 1) {
      return [{ x: cx - 740, y: cy - 240, flank: 'LEFT' }];
    }
    if (count === 2) {
      return [
        { x: 100, y: cy - 260, flank: 'LEFT' },
        { x: 2200, y: cy - 260, flank: 'RIGHT' }
      ];
    }

    // Hub-and-Spoke Slots flanking Central Transit Zone (well within boundary box)
    const leftX = 100;
    const rightX = 2240;
    const bottomY = 1120;
    const topY = 90;

    const flankSlots = [
      { x: leftX, y: 110, flank: 'LEFT' },           // Slot 0: Upper-Left (dc-landing-vcn)
      { x: leftX, y: 980, flank: 'LEFT' },           // Slot 1: Lower-Left (oic)
      { x: rightX, y: 110, flank: 'RIGHT' },         // Slot 2: Upper-Right (Test_VCN)
      { x: rightX, y: 980, flank: 'RIGHT' },         // Slot 3: Lower-Right (test 2)
      { x: cx - 440, y: bottomY, flank: 'BOTTOM' },  // Slot 4: Bottom-Center (test)
      { x: leftX, y: 1850, flank: 'BOTTOM' },        // Slot 5: Bottom-Left
      { x: rightX, y: 1850, flank: 'BOTTOM' },       // Slot 6: Bottom-Right
      { x: cx - 440, y: topY, flank: 'TOP' }         // Slot 7: Top-Center
    ];

    const res = [];
    for (let i = 0; i < count; i++) {
      if (i < flankSlots.length) {
        res.push(flankSlots[i]);
      } else {
        res.push({
          x: leftX + ((i * 160) % 800),
          y: 1850 + Math.floor(i / 2) * 360,
          flank: 'BOTTOM'
        });
      }
    }
    return res;
  }

  createDRGHubElement(drg, defaultX, defaultY, index, totalDrgs) {
    const drgDiv = document.createElement('div');
    drgDiv.id = `drg-hub-${drg.id}`;
    drgDiv.setAttribute('data-drg-id', drg.id);
    
    // Circular Transit Hub with plenty of interior room (w-80 h-80 / 320px) so text and buttons NEVER get covered
    drgDiv.className = `draggable-node centralized-drg-hub relative rounded-full w-80 h-80 border-2 border-sky-400 dark:border-sky-500 bg-white/98 dark:bg-[#161a26]/98 shadow-xl hover:shadow-2xl select-none flex flex-col items-center justify-center p-6 text-center`;
    drgDiv.style.position = 'absolute';
    drgDiv.style.left = `${defaultX}px`;
    drgDiv.style.top = `${defaultY}px`;

    const pos = this.customPositions[drgDiv.id];
    if (pos) {
      drgDiv.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }

    const attCount = (drg.attachments || []).length;
    const rtsCount = (drg.route_tables || []).length;

    drgDiv.innerHTML = `
      <!-- 4 Symmetrical High-Precision Anchor Ports on Perimeter (Green points matching user diagram) -->
      <div id="drg-port-l-${drg.id}" class="drg-perimeter-port absolute -left-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-20" title="DRG Left Transit Port">
        <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
      </div>
      <div id="drg-port-r-${drg.id}" class="drg-perimeter-port absolute -right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-20" title="DRG Right Transit Port">
        <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
      </div>
      <div id="drg-port-t-${drg.id}" class="drg-perimeter-port absolute left-1/2 -translate-x-1/2 -top-2.5 w-5 h-5 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-20" title="DRG Top Transit Port">
        <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
      </div>
      <div id="drg-port-b-${drg.id}" class="drg-perimeter-port absolute left-1/2 -translate-x-1/2 -bottom-2.5 w-5 h-5 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-20" title="DRG Bottom Transit Port">
        <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
      </div>

      <!-- Center Glowing Transit Icon synced with VCN sky borders -->
      <div class="drag-handle cursor-move flex flex-col items-center justify-center space-y-1 w-full max-w-[250px]">
        <div class="relative w-12 h-12 rounded-full bg-sky-500/15 dark:bg-sky-500/25 text-sky-500 flex items-center justify-center font-bold shadow-md border border-sky-400/50 mb-1">
          <i data-lucide="network" class="w-6 h-6"></i>
          <span class="absolute -top-1 -right-1 flex h-3 w-3">
            <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span class="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
          </span>
        </div>

        <span class="px-3 py-1 rounded-full text-xs font-mono font-normal tracking-wider bg-sky-100 dark:bg-sky-950 text-sky-950 dark:text-sky-100 border border-sky-300 dark:border-sky-800">
          DRG TRANSIT HUB
        </span>
        <h3 class="text-base font-medium text-slate-900 dark:text-white tracking-wide truncate max-w-[240px]" title="${this.escape(drg.display_name)}">
          ${this.escape(drg.display_name)}
        </h3>
        <p class="text-xs text-slate-700 dark:text-slate-300 font-mono font-normal">Compartment: ${this.escape(drg.compName || 'Root')}</p>

        <!-- Dual Inspection Triggers: Attachments and Route Tables (Cleanly nestled inside circle) -->
        <div class="flex items-center gap-2 pt-2">
          <button type="button" onclick="event.stopPropagation(); window.visualizer.toggleDrgPanel('${drg.id}', 'attachments')"
            class="px-3 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/70 text-sky-950 dark:text-sky-100 border border-sky-300 dark:border-sky-700 text-xs font-normal flex items-center gap-1.5 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition shadow-xs"
            title="Inspect DRG VCN & Network Attachments (${attCount})">
            <i data-lucide="link" class="w-3.5 h-3.5 text-sky-600"></i>
            <span>${attCount} Attachments</span>
          </button>
          <button type="button" onclick="event.stopPropagation(); window.visualizer.toggleDrgPanel('${drg.id}', 'routing')"
            class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-normal flex items-center gap-1.5 transition shadow-sm"
            title="Inspect DRG Route Tables & Rules (${rtsCount})">
            <i data-lucide="layers" class="w-3.5 h-3.5"></i>
            <span>Routing (${rtsCount})</span>
            <i id="drg-chevron-${drg.id}" data-lucide="chevron-down" class="w-3 h-3 transition-transform"></i>
          </button>
        </div>
      </div>

      <!-- Expandable Complete DRG Console (Matching Oracle Cloud Console exactly as in Snaps 2, 3, 4) -->
      <div id="drg-rts-panel-${drg.id}" class="hidden absolute top-[275px] left-1/2 -translate-x-1/2 w-[620px] p-5 rounded-3xl bg-white dark:bg-[#161a26] border-2 border-sky-400 dark:border-sky-500 shadow-2xl text-left text-xs z-40 select-text">
        <div class="flex items-center justify-between pb-3 mb-3 border-b border-slate-200 dark:border-slate-800">
          <div class="flex items-center gap-2.5">
            <div class="w-8 h-8 rounded-lg bg-sky-500/10 text-sky-500 flex items-center justify-center font-bold border border-sky-500/30">
              <i data-lucide="network" class="w-4.5 h-4.5"></i>
            </div>
            <div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-sm text-slate-800 dark:text-white">${this.escape(drg.display_name)}</span>
                <span class="px-2 py-0.2 rounded text-[9.5px] font-mono font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700">
                  ${drg.lifecycle_state || 'Available'}
                </span>
              </div>
              <p class="text-[10px] text-slate-500 dark:text-slate-400 font-mono">Dynamic routing gateway &bull; Compartment: ${this.escape(drg.compName || 'Root')}</p>
            </div>
          </div>
          <button type="button" onclick="event.stopPropagation(); window.visualizer.toggleDrgPanel('${drg.id}')" class="text-slate-400 hover:text-slate-600 dark:hover:text-white p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>

        <!-- Oracle Cloud Console 3 Main Tabs: Details, Attachments, Routing -->
        <div class="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2 mb-3">
          <button type="button" id="drg-tab-btn-att-${drg.id}" onclick="event.stopPropagation(); window.visualizer.switchDrgTab('${drg.id}', 'attachments')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold bg-sky-500 text-white flex items-center gap-1.5 transition">
            <i data-lucide="link" class="w-3.5 h-3.5"></i>
            <span>Attachments (${attCount})</span>
          </button>
          <button type="button" id="drg-tab-btn-rts-${drg.id}" onclick="event.stopPropagation(); window.visualizer.switchDrgTab('${drg.id}', 'routing')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-sky-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 transition">
            <i data-lucide="layers" class="w-3.5 h-3.5"></i>
            <span>Routing (${rtsCount})</span>
          </button>
          <button type="button" id="drg-tab-btn-details-${drg.id}" onclick="event.stopPropagation(); window.visualizer.switchDrgTab('${drg.id}', 'details')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-sky-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 transition">
            <i data-lucide="info" class="w-3.5 h-3.5"></i>
            <span>Details</span>
          </button>
        </div>

        <!-- TAB 1: ATTACHMENTS (Matching Snap 3 exactly with all 6 OCI attachment sections) -->
        <div id="drg-tab-content-att-${drg.id}" class="space-y-3.5 max-h-[380px] overflow-y-auto pr-1">
          <div>
            <div class="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-200 dark:border-slate-800">
              <span class="font-bold text-xs text-slate-800 dark:text-slate-200">VCN attachments</span>
              <span class="text-[10px] text-slate-400 font-mono">${(drg.attachments || []).length} connected</span>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr class="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-mono">
                    <th class="py-1 px-2">Attachment name</th>
                    <th class="py-1 px-2">State</th>
                    <th class="py-1 px-2">Virtual cloud network</th>
                    <th class="py-1 px-2">DRG route table</th>
                    <th class="py-1 px-2">Route type</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100 dark:divide-slate-800/60 font-mono text-[10.5px]">
                  ${(drg.attachments || []).map(att => `
                    <tr class="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                      <td class="py-1.5 px-2 font-bold text-sky-700 dark:text-sky-300">${this.escape(att.display_name)}</td>
                      <td class="py-1.5 px-2">
                        <span class="px-2 py-0.5 rounded text-[9.5px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                          ${att.lifecycle_state || 'Attached'}
                        </span>
                      </td>
                      <td class="py-1.5 px-2 text-slate-700 dark:text-slate-200 font-semibold">${this.escape(att.vcn_name || att.display_name.replace('-drg-attachment', ''))}</td>
                      <td class="py-1.5 px-2 text-indigo-600 dark:text-indigo-400 truncate max-w-[160px]" title="${this.escape(att.drg_route_table_name || 'Autogenerated Drg Route Table for VCN attachments')}">
                        ${this.escape(att.drg_route_table_name || 'Autogenerated Drg Route Table for VCN attachments')}
                      </td>
                      <td class="py-1.5 px-2 text-slate-500 dark:text-slate-400">${att.route_type || 'Subnet CIDR blocks'}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <!-- Other OCI Attachment Sections from Documentation & Snap 3 -->
          <div class="space-y-2 pt-1 border-t border-slate-200 dark:border-slate-800 text-[10.5px]">
            <div class="flex items-center justify-between p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="font-semibold text-slate-700 dark:text-slate-300">Virtual circuit attachments (FastConnect)</span>
              <span class="font-mono text-slate-400 text-[10px]">${(drg.fastconnect_attachments || []).length} items</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="font-semibold text-slate-700 dark:text-slate-300">IPSec tunnel attachments</span>
              <span class="font-mono text-slate-400 text-[10px]">${(drg.ipsec_attachments || []).length} items</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="font-semibold text-slate-700 dark:text-slate-300">Remote peering connection attachments</span>
              <span class="font-mono text-slate-400 text-[10px]">0 items</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="font-semibold text-slate-700 dark:text-slate-300">Loopback attachments</span>
              <span class="font-mono text-slate-400 text-[10px]">0 items</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="font-semibold text-slate-700 dark:text-slate-300">Cross-tenancy attachments</span>
              <span class="font-mono text-slate-400 text-[10px]">0 items</span>
            </div>
          </div>
        </div>

        <!-- TAB 2: ROUTING (Matching Snap 4 exactly with DRG Route Tables & Import Route Distributions) -->
        <div id="drg-tab-content-rts-${drg.id}" class="space-y-3.5 max-h-[380px] overflow-y-auto pr-1 hidden">
          <div>
            <div class="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-200 dark:border-slate-800">
              <span class="font-bold text-xs text-slate-800 dark:text-slate-200">DRG route tables</span>
              <span class="text-[10px] text-slate-400 font-mono">${(drg.route_tables || []).length} tables</span>
            </div>
            <input type="text" oninput="window.visualizer.filterDrgRoutes('${drg.id}', this.value)"
              placeholder="Filter routes by CIDR or Next-Hop..."
              class="w-full px-2.5 py-1 text-[11px] rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-sky-500 mb-2">

            <div class="space-y-2" id="drg-rts-list-${drg.id}">
              ${(drg.route_tables || []).map(rt => `
                <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div class="flex items-center justify-between text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                    <div class="flex items-center gap-1.5">
                      <i data-lucide="compass" class="w-3.5 h-3.5 text-sky-500"></i>
                      <span class="font-bold truncate max-w-[340px]" title="${this.escape(rt.display_name)}">${this.escape(rt.display_name)}</span>
                    </div>
                    <span class="px-2 py-0.2 rounded text-[9.5px] font-mono bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                      ${rt.lifecycle_state || 'Available'}
                    </span>
                  </div>
                  <div class="text-[10px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-3 gap-y-1 font-mono">
                    <span>Default for: <b>${this.escape(rt.default_for_attachment_types || 'All attachments')}</b></span>
                    <span>Import: <b>${this.escape(rt.import_route_distribution || 'Auto')}</b></span>
                  </div>
                  <div class="space-y-1 pt-1">
                    ${(rt.rules || []).map(r => `
                      <div class="drg-rule-row text-[10px] font-mono p-1.5 rounded bg-white dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 flex items-center justify-between"
                        data-search="${(r.destination + ' ' + (r.next_hop_drg_attachment_id || '')).toLowerCase()}">
                        <span class="text-emerald-600 dark:text-emerald-400 font-bold">${r.destination}</span>
                        <span class="text-slate-600 dark:text-slate-300 truncate max-w-[200px]" title="${r.next_hop_drg_attachment_id || 'Transit Attachment'}">
                          Next-Hop: ${r.next_hop_drg_attachment_id ? r.next_hop_drg_attachment_id.substring(0, 16) + '...' : 'Transit Attachment'}
                        </span>
                      </div>
                    `).join('')}
                    ${(!rt.rules || rt.rules.length === 0) ? `
                      <div class="text-[10px] text-slate-400 italic">Dynamic rules generated via import route distribution.</div>
                    ` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

          <!-- Import Route Distributions Section (Snap 4) -->
          <div class="pt-2 border-t border-slate-200 dark:border-slate-800">
            <div class="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-200 dark:border-slate-800">
              <span class="font-bold text-xs text-slate-800 dark:text-slate-200">Import route distributions</span>
              <span class="text-[10px] text-slate-400 font-mono">2 distributions</span>
            </div>
            <div class="space-y-1.5 font-mono text-[10.5px]">
              <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div class="font-bold text-slate-800 dark:text-slate-200">Autogenerated Import Route Distribution for VCN Routes</div>
                  <div class="text-[9.5px] text-slate-400">Distribution Type: Import &bull; Created: Nov 25, 2026, 06:58 UTC</div>
                </div>
                <span class="px-2 py-0.5 rounded text-[9.5px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">Available</span>
              </div>
              <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div class="font-bold text-slate-800 dark:text-slate-200">Autogenerated Import Route Distribution for ALL routes</div>
                  <div class="text-[9.5px] text-slate-400">Distribution Type: Import &bull; Created: Nov 25, 2026, 06:58 UTC</div>
                </div>
                <span class="px-2 py-0.5 rounded text-[9.5px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">Available</span>
              </div>
            </div>
          </div>

          <!-- Export Route Distributions Section (Snap 4) -->
          <div class="pt-2 border-t border-slate-200 dark:border-slate-800">
            <div class="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-200 dark:border-slate-800">
              <span class="font-bold text-xs text-slate-800 dark:text-slate-200">Export route distributions</span>
              <span class="text-[10px] text-slate-400 font-mono">2 distributions</span>
            </div>
            <div class="space-y-1.5 font-mono text-[10.5px]">
              <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div class="font-bold text-slate-800 dark:text-slate-200">Autogenerated Export Route Distribution for VCN Routes</div>
                  <div class="text-[9.5px] text-slate-400">Distribution Type: Export &bull; Criteria: All VCN attachment routes</div>
                </div>
                <span class="px-2 py-0.5 rounded text-[9.5px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">Available</span>
              </div>
              <div class="p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div class="font-bold text-slate-800 dark:text-slate-200">Autogenerated Export Route Distribution for ALL routes</div>
                  <div class="text-[9.5px] text-slate-400">Distribution Type: Export &bull; Criteria: All attachment routes</div>
                </div>
                <span class="px-2 py-0.5 rounded text-[9.5px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">Available</span>
              </div>
            </div>
          </div>
        </div>

        <!-- TAB 3: DETAILS (Matching Snap 2) -->
        <div id="drg-tab-content-details-${drg.id}" class="space-y-2.5 max-h-[380px] overflow-y-auto pr-1 hidden font-mono text-[11px]">
          <div class="grid grid-cols-2 gap-2.5">
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="text-slate-400 text-[10px] block">Dynamic Routing Gateway</span>
              <span class="font-bold text-slate-800 dark:text-slate-200">${this.escape(drg.display_name)}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="text-slate-400 text-[10px] block">Compartment</span>
              <span class="font-bold text-slate-800 dark:text-slate-200">${this.escape(drg.compName || 'Root')}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="text-slate-400 text-[10px] block">Lifecycle State</span>
              <span class="font-bold text-emerald-600 dark:text-emerald-400">${drg.lifecycle_state || 'Available'}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span class="text-slate-400 text-[10px] block">Oracle Redundancy Status</span>
              <span class="font-bold text-slate-600 dark:text-slate-300">--</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 col-span-2">
              <span class="text-slate-400 text-[10px] block">Created Time</span>
              <span class="font-bold text-slate-800 dark:text-slate-200">${drg.time_created || 'Nov 25, 2026, 06:58 UTC'}</span>
            </div>
          </div>
        </div>
      </div>
    `;

    return drgDiv;
  }

  getVcnById(vcnId) {
    if (!this.topology) return null;
    for (const comp of this.topology.compartments || []) {
      for (const v of comp.vcns || []) {
        if (v.id === vcnId) return v;
      }
    }
    return null;
  }

  createVCNElement(vcn, slotX = 80, slotY = 120, flank = 'LEFT') {
    const vcnDiv = document.createElement('div');
    vcnDiv.id = `vcn-${vcn.id}`;
    vcnDiv.setAttribute('data-vcn-id', vcn.id);

    // Color theme flexibility: 'vibrant' (default), 'sky', or 'template'
    const theme = this.colorTheme || 'vibrant';
    let vcnBorderClass = 'border-2 border-sky-500/90 dark:border-sky-400/90 shadow-2xl shadow-sky-500/10';
    let vcnIconClass = 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/40';
    let vcnBadgeClass = 'bg-sky-100 hover:bg-sky-200 dark:bg-sky-950 dark:hover:bg-sky-900 text-sky-950 dark:text-sky-100 border-2 border-sky-400 dark:border-sky-600 font-normal';
    let vcnCidrClass = 'bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-200 border-2 border-sky-400 dark:border-sky-600';

    if (theme === 'template') {
      vcnBorderClass = 'border-2 border-red-500 shadow-2xl';
      vcnIconClass = 'bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/40';
      vcnBadgeClass = 'bg-red-100 hover:bg-red-200 dark:bg-red-950 dark:hover:bg-red-900 text-red-950 dark:text-red-100 border-2 border-red-400 dark:border-red-600 font-normal';
      vcnCidrClass = 'bg-red-100 text-red-950 dark:bg-red-950 dark:text-red-200 border-2 border-red-400 dark:border-red-600';
    } else if (theme === 'sky') {
      vcnBorderClass = 'border-2 border-blue-600 dark:border-blue-400 shadow-2xl';
      vcnIconClass = 'bg-blue-600/10 text-blue-600 dark:text-blue-400 border border-blue-500/40';
      vcnBadgeClass = 'bg-blue-100 hover:bg-blue-200 dark:bg-blue-950 dark:hover:bg-blue-900 text-blue-950 dark:text-blue-100 border-2 border-blue-400 dark:border-blue-600 font-normal';
      vcnCidrClass = 'bg-blue-100 text-blue-950 dark:bg-blue-950 dark:text-blue-200 border-2 border-blue-400 dark:border-blue-600';
    }

    vcnDiv.className = `draggable-node vcn-spoke-card rounded-3xl ${vcnBorderClass} bg-white/98 dark:bg-[#161a26]/98 p-5 select-none transition-shadow`;
    vcnDiv.style.position = 'absolute';
    vcnDiv.style.left = `${slotX}px`;
    vcnDiv.style.top = `${slotY}px`;

    const subCount = (vcn.subnets || []).length;
    const instCount = (vcn.subnets || []).reduce((acc, s) => acc + (s.resources || []).length, 0);
    const rawGateways = vcn.gateways || [];

    // Dynamically calculate width so all gateways align strictly in a single horizontal row (Snap 2 / Image 10)
    const minGwWidth = rawGateways.length * 190 + 90;
    const baseWidth = (subCount > 1 || instCount > 1) ? 840 : 560;
    const finalWidth = Math.max(baseWidth, minGwWidth);
    vcnDiv.style.width = `${finalWidth}px`;

    const pos = this.customPositions[vcnDiv.id];
    if (pos) {
      vcnDiv.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }

    // Top Row of Gateway Boxes with Distinct Color Coding & Top Green Anchor Dots
    let gatewaysHtml = '';
    if (rawGateways.length > 0) {
      // Sort gateways so DRG attachments face the central DRG direction cleanly
      const sortedGateways = [...rawGateways].sort((a, b) => {
        const aIsDrg = (a.gateway_type === 'drgs' || a.gateway_type === 'drg_attachments');
        const bIsDrg = (b.gateway_type === 'drgs' || b.gateway_type === 'drg_attachments');
        if (flank === 'RIGHT') {
          return aIsDrg ? -1 : (bIsDrg ? 1 : 0);
        } else {
          return aIsDrg ? 1 : (bIsDrg ? -1 : 0);
        }
      });

      gatewaysHtml = sortedGateways.map(gw => {
        let icon = 'globe';
        let typeLabel = 'Internet Gateway';
        let subText = 'Public Internet';
        let gwBoxClass = (theme === 'template')
          ? 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100'
          : 'border-2 border-rose-500 bg-rose-50/95 dark:bg-rose-950/70 text-rose-950 dark:text-rose-100';
        let gwIconClass = (theme === 'template') ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400';

        if (gw.gateway_type === 'nat_gateways') {
          typeLabel = 'NAT Gateway';
          icon = 'arrow-up-right';
          subText = gw.nat_ip ? `IP: ${gw.nat_ip}` : 'Outbound NAT';
          gwBoxClass = (theme === 'template')
            ? 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100'
            : 'border-2 border-cyan-500 bg-cyan-50/95 dark:bg-cyan-950/70 text-cyan-950 dark:text-cyan-100';
          gwIconClass = (theme === 'template') ? 'text-amber-600 dark:text-amber-400' : 'text-cyan-600 dark:text-cyan-400';
        } else if (gw.gateway_type === 'service_gateways') {
          typeLabel = 'Service Gateway';
          icon = 'cpu';
          subText = 'Oracle Services (OSN)';
          gwBoxClass = 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100';
          gwIconClass = 'text-amber-600 dark:text-amber-400';
        } else if (gw.gateway_type === 'local_peering_gateways') {
          typeLabel = 'LPG Peering';
          icon = 'git-commit';
          subText = gw.peering_status || 'Peered';
          gwBoxClass = (theme === 'template')
            ? 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100'
            : 'border-2 border-fuchsia-500 bg-fuchsia-50/95 dark:bg-fuchsia-950/70 text-fuchsia-950 dark:text-fuchsia-100';
          gwIconClass = (theme === 'template') ? 'text-amber-600 dark:text-amber-400' : 'text-fuchsia-600 dark:text-fuchsia-400';
        } else if (gw.gateway_type === 'drgs' || gw.gateway_type === 'drg_attachments') {
          typeLabel = 'DRG Attachment';
          icon = 'network';
          subText = 'VCN Attachment';
          gwBoxClass = (theme === 'template')
            ? 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100'
            : 'border-2 border-indigo-500 bg-indigo-50/95 dark:bg-indigo-950/70 text-indigo-950 dark:text-indigo-100';
          gwIconClass = (theme === 'template') ? 'text-amber-600 dark:text-amber-400' : 'text-indigo-600 dark:text-indigo-400';
        } else if (gw.gateway_type === 'fastconnect_circuits') {
          typeLabel = 'FastConnect';
          icon = 'zap';
          subText = gw.bandwidth_shape_name || 'Circuit';
          gwBoxClass = (theme === 'template')
            ? 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100'
            : 'border-2 border-purple-500 bg-purple-50/95 dark:bg-purple-950/70 text-purple-950 dark:text-purple-100';
          gwIconClass = (theme === 'template') ? 'text-amber-600 dark:text-amber-400' : 'text-purple-600 dark:text-purple-400';
        } else if (gw.gateway_type === 'ipsec_connections') {
          typeLabel = 'IPSec VPN';
          icon = 'shield';
          subText = 'VPN Tunnel';
          gwBoxClass = (theme === 'template')
            ? 'border-2 border-amber-500 bg-amber-50/95 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100'
            : 'border-2 border-teal-500 bg-teal-50/95 dark:bg-teal-950/70 text-teal-950 dark:text-teal-100';
          gwIconClass = (theme === 'template') ? 'text-amber-600 dark:text-amber-400' : 'text-teal-600 dark:text-teal-400';
        }

        return `
          <!-- Gateway Box with Top Green Anchor Dot (Fixed in Top Row, Aligned in Straight Line as per Snap 2) -->
          <div id="gw-${gw.id}" data-gateway-type="${gw.gateway_type}" class="gateway-node relative flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl ${gwBoxClass} shrink-0 cursor-pointer hover:brightness-105 transition shadow-sm select-none"
            onclick="window.app.inspectEntity('gateway', '${gw.id}')"
            title="${this.escape(gw.display_name)} (Click to inspect gateway configuration)">
            
            <!-- Green Anchor Point Dot on top edge of Gateway (Snap 2) -->
            <div id="att-port-${gw.id}" class="att-port-dot absolute -top-2.5 left-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-30" title="Gateway Transit Point">
              <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
            </div>

            <i data-lucide="${icon}" class="w-4.5 h-4.5 ${gwIconClass} shrink-0"></i>
            <div>
              <div class="font-medium text-sm leading-tight whitespace-nowrap text-slate-900 dark:text-white">${typeLabel}</div>
              <div class="text-xs font-mono leading-tight font-normal whitespace-nowrap text-slate-700 dark:text-slate-300">${subText}</div>
            </div>
          </div>
        `;
      }).join('');
    } else {
      gatewaysHtml = `
        <div class="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-normal">
          <i data-lucide="info" class="w-4 h-4 text-slate-500"></i>
          <span>No gateways attached</span>
        </div>
      `;
    }

    // Track which Route Tables and Security Lists are assigned to Subnets in this VCN
    const assignedRtIds = new Set();
    const assignedSlIds = new Set();
    (vcn.subnets || []).forEach(s => {
      if (s.route_table && s.route_table.id) assignedRtIds.add(s.route_table.id);
      (s.security_list_ids || []).forEach(id => assignedSlIds.add(id));
      (s.security_lists || []).forEach(sl => { if (sl.id) assignedSlIds.add(sl.id); });
    });

    // Route Tables Ribbon with High-Contrast Legible Badges
    let routeTablesHtml = '';
    const routeTables = vcn.route_tables || [];
    if (routeTables.length > 0) {
      routeTablesHtml = routeTables.map(rt => {
        const rulesCount = (rt.rules || []).length;
        const isAssigned = assignedRtIds.has(rt.id);
        return `
          <div id="rt-${rt.id}" class="route-table-badge flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 text-slate-900 dark:text-white border-2 border-amber-400 dark:border-amber-600 text-xs font-normal cursor-pointer hover:brightness-110 shadow-sm transition"
            onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('route_table', '${rt.id}', this); } else { window.app.openRuleInspector('route_table', '${rt.id}'); }" title="Click to view ${rulesCount} rules in Route Table: ${this.escape(rt.display_name)}">
            <i data-lucide="compass" class="w-4 h-4 text-amber-600 shrink-0"></i>
            <span class="truncate max-w-[260px] font-medium">${this.escape(rt.display_name)}</span>
            <span class="text-xs font-mono font-semibold px-2 py-0.5 rounded bg-amber-200 dark:bg-amber-900 text-amber-950 dark:text-amber-100 border border-amber-300 dark:border-amber-700">${rulesCount} rules</span>
            ${!isAssigned ? '<span class="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">Unassigned</span>' : ''}
          </div>
        `;
      }).join('');
    }

    // Unassigned Route Tables & VCN Security Lists for VCN End footer
    const unassignedRts = routeTables.filter(rt => !assignedRtIds.has(rt.id));
    const vcnSecLists = vcn.security_lists || [];
    const vcnEndRtsHtml = unassignedRts.length > 0
      ? unassignedRts.map(rt => `
          <span class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/70 text-slate-900 dark:text-amber-100 border-2 border-amber-400 dark:border-amber-600 cursor-pointer hover:brightness-105 transition shadow-2xs select-none text-xs font-medium"
            onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('route_table', '${rt.id}', this); } else { window.app.openRuleInspector('route_table', '${rt.id}'); }"
            title="Unassigned Route Table: ${this.escape(rt.display_name)} (Click to view rules)">
            <i data-lucide="compass" class="w-3.5 h-3.5 text-amber-600 shrink-0"></i>
            <span>${this.escape(rt.display_name)}</span>
            <span class="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">Unassigned</span>
          </span>
        `).join('')
      : '<span class="text-xs text-slate-500 dark:text-slate-400 italic">All Route Tables are assigned to subnets</span>';

    const vcnEndSlsHtml = vcnSecLists.length > 0
      ? vcnSecLists.map(sl => {
          const isAssigned = assignedSlIds.has(sl.id);
          const totalSlRules = (sl.ingress_rules || []).length + (sl.egress_rules || []).length;
          return `
            <span class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 text-emerald-950 dark:text-emerald-100 border-2 border-emerald-400 dark:border-emerald-600 cursor-pointer hover:brightness-105 transition shadow-2xs select-none text-xs font-medium"
              onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('security_list', '${sl.id}', this); } else { window.app.openRuleInspector('security_list', '${sl.id}'); }"
              title="Security List: ${this.escape(sl.display_name)} (${totalSlRules} rules)">
              <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"></i>
              <span>${this.escape(sl.display_name)}</span>
              <span class="text-[11px] font-mono px-1.5 py-0.5 rounded bg-emerald-200 dark:bg-emerald-900 text-emerald-950 dark:text-emerald-100 font-semibold">${totalSlRules} rules</span>
              ${!isAssigned ? '<span class="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">Unassigned</span>' : ''}
            </span>
          `;
        }).join('')
      : '<span class="text-xs text-slate-500 dark:text-slate-400 italic">No Security Lists in this VCN</span>';

    vcnDiv.innerHTML = `
      <!-- 1. TOP GATEWAYS DOCK (All Gateways aligned in a single straight line as per Snap 2) -->
      <div class="vcn-gateways-dock flex items-center gap-3 overflow-x-auto pt-2 pb-3.5 mb-3 border-b-2 border-slate-200 dark:border-slate-800/80 shrink-0 flex-nowrap">
        <span class="text-xs font-normal uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1 shrink-0 select-none">
          <i data-lucide="network" class="w-4 h-4 text-sky-500"></i>
          <span>Gateways:</span>
        </span>
        <div class="flex items-center gap-3 shrink-0 flex-nowrap">
          ${gatewaysHtml}
        </div>
      </div>

      <!-- 2. VCN HEADER & DRAG HANDLE (Slim Normal Letters, Non-Bold) -->
      <div class="drag-handle-vcn vcn-drag-header drag-handle flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-200 dark:border-slate-800 cursor-grab active:cursor-grabbing group select-none">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl ${vcnIconClass} flex items-center justify-center font-normal shadow-sm">
            <i data-lucide="cloud" class="w-5 h-5"></i>
          </div>
          <div>
            <div class="flex items-center gap-2.5 flex-wrap">
              <span class="text-base font-medium whitespace-nowrap text-slate-900 dark:text-white hover:text-sky-500 transition cursor-pointer" 
                onclick="window.app.inspectEntity('vcn', '${vcn.id}')">${this.escape(vcn.display_name)}</span>
              <span class="text-xs font-mono font-normal px-2.5 py-0.5 rounded-md ${vcnCidrClass}">
                ${vcn.cidr_block}
              </span>
              ${vcn.dns_label ? `<span class="text-xs font-mono font-normal text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 rounded-md border border-slate-300 dark:border-slate-700">(${vcn.dns_label})</span>` : ''}
              
              <span class="px-2.5 py-0.5 rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-2 border-slate-300 dark:border-slate-700 flex items-center gap-1 font-normal text-xs cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-700 transition" 
                onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('vcn_nsgs', '${vcn.id}', this); } else { window.app.openRuleInspector('vcn_nsgs', '${vcn.id}'); }" title="Click to view and filter all ${(vcn.nsgs || []).length} Network Security Groups in this VCN">
                <i data-lucide="shield" class="w-3.5 h-3.5 text-slate-700 dark:text-slate-300"></i>
                <span>${(vcn.nsgs || []).length} NSGs</span>
              </span>

              <button type="button" onclick="event.stopPropagation(); window.visualizer.resetVcnLayout('${vcn.id}')" 
                class="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border-2 border-slate-300 dark:border-slate-700 text-xs font-normal flex items-center gap-1 transition" title="Reset all subnets, instances, and gateways in this VCN to default layout">
                <i data-lucide="rotate-ccw" class="w-3.5 h-3.5 text-slate-700 dark:text-slate-300"></i>
                <span>Reset Layout</span>
              </button>

              <span class="drag-handle-badge drag-handle-vcn ${vcnBadgeClass} text-xs font-medium cursor-grab active:cursor-grabbing hover:scale-105 transition-transform" title="Click and drag to move this VCN anywhere on the canvas">
                <i data-lucide="grip-vertical" class="w-3.5 h-3.5"></i>
                <span>Drag VCN</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. VCN ROUTING BAR (Middle Section as per Snap 2) -->
      <div class="flex items-center gap-2 p-2.5 mb-4 rounded-xl bg-slate-100/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 text-xs flex-wrap">
        <span class="text-xs font-normal uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0">
          <i data-lucide="compass" class="w-4 h-4 text-amber-500"></i>
          <span>Route Tables:</span>
        </span>
        <div class="flex items-center gap-2 flex-wrap flex-1">
          ${routeTablesHtml || '<span class="text-slate-800 dark:text-slate-200 font-normal text-xs">Default Routing</span>'}
        </div>
      </div>

      <!-- 4. SUBNETS CONTAINER (Bottom Section as per Snap 2) -->
      <div class="subnets-grid grid grid-cols-1 ${vcn.subnets && vcn.subnets.length > 1 ? 'lg:grid-cols-2' : ''} gap-4 items-start"></div>

      <!-- 5. VCN END FOOTER: Unassigned Route Tables & VCN Security Lists -->
      <div class="mt-4 pt-3 border-t-2 border-slate-200 dark:border-slate-800 space-y-2">
        <div class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 text-xs flex-wrap">
          <span class="text-xs font-semibold uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0">
            <i data-lucide="compass" class="w-4 h-4 text-amber-500"></i>
            <span>Unassigned Route Tables:</span>
          </span>
          <div class="flex items-center gap-2 flex-wrap flex-1">
            ${vcnEndRtsHtml}
          </div>
        </div>
        <div class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 text-xs flex-wrap">
          <span class="text-xs font-semibold uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0">
            <i data-lucide="shield-check" class="w-4 h-4 text-emerald-500"></i>
            <span>VCN Security Lists:</span>
          </span>
          <div class="flex items-center gap-2 flex-wrap flex-1">
            ${vcnEndSlsHtml}
          </div>
        </div>
      </div>
    `;

    const subnetsGrid = vcnDiv.querySelector('.subnets-grid');

    if (!vcn.subnets || vcn.subnets.length === 0) {
      const emptySub = document.createElement('div');
      emptySub.className = 'col-span-full py-4 px-4 text-center text-xs text-slate-950 dark:text-white font-normal border-2 border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/60 rounded-xl flex items-center justify-center gap-2';
      emptySub.innerHTML = `<i data-lucide="info" class="w-4 h-4 text-slate-600 dark:text-slate-300"></i><span>No subnets configured yet in VCN "${this.escape(vcn.display_name)}".</span>`;
      subnetsGrid.appendChild(emptySub);
    } else {
      vcn.subnets.forEach(sub => {
        const subEl = this.createSubnetElement(sub);
        subnetsGrid.appendChild(subEl);
      });
    }

    return vcnDiv;
  }

  createSubnetElement(sub) {
    const isPublic = !sub.prohibit_public_ip_on_vnic;
    const resources = sub.resources || [];
    const subDiv = document.createElement('div');
    subDiv.id = `subnet-${sub.id}`;
    
    const borderClass = isPublic 
      ? 'border-2 border-emerald-400 dark:border-emerald-500 bg-emerald-500/[0.04]' 
      : 'border-2 border-sky-400 dark:border-sky-500 bg-sky-500/[0.04]';

    const badgeClass = isPublic 
      ? 'bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border-emerald-400 dark:border-emerald-700' 
      : 'bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-200 border-sky-400 dark:border-sky-700';

    subDiv.className = `draggable-node rounded-2xl ${borderClass} col-span-1 p-4 flex flex-col gap-3 transition hover:shadow-xl cursor-pointer node-card shadow-sm`;

    const pos = this.customPositions[subDiv.id];
    if (pos) {
      subDiv.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }

    subDiv.onclick = (e) => {
      if (e.target.closest('.resource-card, .drag-handle, .drag-handle-badge, button')) return;
      window.app.inspectEntity('subnet', sub.id);
    };

    let workloadsHtml = '';
    if (resources.length > 0) {
      workloadsHtml = resources.map(res => {
        let isRunning = res.state === 'RUNNING';
        let statusDot = isRunning 
          ? '<span class="w-2.5 h-2.5 rounded-full bg-emerald-500 shadow-sm shadow-emerald-500/80 animate-pulse"></span>' 
          : '<span class="w-2.5 h-2.5 rounded-full bg-amber-500"></span>';

        let ipBadge = res.private_ips && res.private_ips.length > 0 ? res.private_ips[0] : '';
        let pubIpBadge = res.public_ips && res.public_ips.length > 0 ? res.public_ips[0] : '';

        // Workload type badge (VM / DB / ALB) - Slim, normal font styling
        let workloadKind = res.workload_type || (res.kind === 'DATABASE' ? 'DB' : (res.kind === 'LOAD_BALANCER' ? 'ALB' : 'VM'));
        let kindBadgeClass = 'bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-200 border-violet-400 dark:border-violet-700 font-normal';
        let kindLabel = 'VM Instance';
        let kindIcon = 'server';

        if (workloadKind === 'DB') {
          kindBadgeClass = 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200 border-amber-400 dark:border-amber-700 font-normal';
          kindLabel = 'Database System';
          kindIcon = 'database';
        } else if (workloadKind === 'ALB') {
          kindBadgeClass = 'bg-cyan-100 text-cyan-950 dark:bg-cyan-950 dark:text-cyan-200 border-cyan-400 dark:border-cyan-700 font-normal';
          kindLabel = 'Load Balancer';
          kindIcon = 'split';
        }

        // Attached NSGs & WAF (works for both VMs and Load Balancers)
        const vnic = res.primary_vnic || {};
        const nsgs = res.nsgs || vnic.nsgs || [];
        let nsgBadges = '';
        if (nsgs.length > 0) {
          nsgBadges = nsgs.map(n => `
            <button type="button" onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('nsg', '${n.id}', this); } else { window.app.openRuleInspector('nsg', '${n.id}'); }"
              class="px-2 py-0.5 rounded text-xs font-normal bg-sky-100 hover:bg-sky-200 dark:bg-sky-900/80 dark:hover:bg-sky-800 text-sky-950 dark:text-sky-100 border border-sky-400 dark:border-sky-600 flex items-center gap-1 transition shadow-2xs" 
              title="Click to expand and filter all ${(n.rules || []).length} rules in NSG: ${this.escape(n.display_name)}">
              <i data-lucide="shield" class="w-3.5 h-3.5 text-sky-500"></i>
              <span>NSG: ${this.escape(n.display_name)} (${(n.rules || []).length} rules)</span>
              <i data-lucide="chevron-right" class="w-3 h-3 opacity-80"></i>
            </button>
          `).join(' ');
        }

        const wafBadge = workloadKind === 'ALB'
          ? (res.waf
              ? `<span class="px-2 py-0.5 rounded text-xs font-semibold bg-purple-100 text-purple-950 dark:bg-purple-950 dark:text-purple-200 border border-purple-400 dark:border-purple-600 inline-flex items-center gap-1 shadow-2xs" title="Web Application Firewall Policy Active"><i data-lucide="shield-check" class="w-3.5 h-3.5 text-purple-600"></i> WAF: ${this.escape(res.waf.display_name)} (${this.escape(res.waf.lifecycle_state)})</span>`
              : `<span class="px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700 inline-flex items-center gap-1"><i data-lucide="shield-off" class="w-3.5 h-3.5 text-slate-400"></i> WAF: None</span>`)
          : '';

        const rtName = sub.route_table ? sub.route_table.display_name : 'Default';

        // Dynamic width for Load Balancer so up to 5 backends fit cleanly in a single line (or 2 lines if > 5)
        let maxLbCols = 2;
        if (workloadKind === 'ALB') {
          (res.backend_sets || []).forEach(bs => {
            const cnt = (bs.backends || []).length;
            const c = cnt > 5 ? Math.ceil(cnt / 2) : Math.max(1, cnt);
            if (c > maxLbCols) maxLbCols = c;
          });
        }
        const lbDefaultWidth = Math.max(460, maxLbCols * 185 + 56);
        const cardWidthCls = workloadKind === 'ALB'
          ? 'lb-resizable resize overflow-auto min-w-[360px] border-orange-500 dark:border-orange-400'
          : 'w-full sm:w-[345px] max-w-[360px] border-slate-300 dark:border-slate-700 hover:border-emerald-500';
        const cardWidthStyle = workloadKind === 'ALB' ? `style="width: ${lbDefaultWidth}px;"` : '';
        return `
          <div id="res-${res.id}" ${cardWidthStyle} class="resource-card relative ${cardWidthCls} p-3.5 rounded-xl bg-white dark:bg-[#1a1e2b] border-2 transition shadow-sm space-y-2.5 select-none"
            onclick="event.stopPropagation(); window.app.inspectEntity('resource', '${res.id}')"
            title="Click to inspect workload details, IPs, and attached security rules.">
            <!-- Top Center Port Anchor for Trace Flow Connectors -->
            <div id="vm-port-${res.id}" class="att-port-dot vm-top-port absolute -top-2 left-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md opacity-0 transition-opacity z-30"></div>
            
            <!-- Top Header: Workload Name & Status -->
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 truncate">
                <i data-lucide="${kindIcon}" class="w-4 h-4 text-violet-500 shrink-0"></i>
                <span class="font-medium text-sm truncate text-slate-900 dark:text-white">${this.escape(res.name)}</span>
                <span class="px-2 py-0.5 rounded text-xs font-normal ${kindBadgeClass} border">${kindLabel}</span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <div class="drag-handle-resource cursor-move text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 p-0.5" title="Move instance inside subnet">
                  <i data-lucide="grip-horizontal" class="w-4 h-4"></i>
                </div>
                <div class="flex items-center gap-1 text-xs font-normal uppercase tracking-wider text-slate-800 dark:text-slate-200">
                  ${statusDot}
                  <span>${res.state}</span>
                </div>
              </div>
            </div>

            <!-- Shape & Image Badges -->
            <div class="space-y-0.5 text-xs text-slate-700 dark:text-slate-300 font-normal">
              <div class="flex items-center gap-1.5 font-normal">
                <i data-lucide="cpu" class="w-3.5 h-3.5 text-slate-400 shrink-0"></i>
                <span class="font-mono text-xs">${res.shape || 'Compute Instance'}</span>
              </div>
              <div class="flex items-center gap-1.5 font-normal text-slate-600 dark:text-slate-400 truncate" title="OS Image: ${this.escape(res.image_name || 'Oracle Linux')}">
                <i data-lucide="disc" class="w-3.5 h-3.5 text-indigo-500 shrink-0"></i>
                <span class="truncate font-mono text-xs">${this.escape(res.image_name || 'Oracle Linux / Custom')}</span>
              </div>
            </div>

            <!-- Compact, High-Clarity IP Badges (Snug layout without wasted gaps) -->
            <div class="flex flex-wrap items-center gap-2 text-xs font-normal">
              ${workloadKind === 'ALB' ? `
                <span class="px-2 py-0.5 rounded-md text-[11px] font-bold border ${res.is_private ? 'bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-700' : 'bg-emerald-100 text-emerald-950 border-emerald-400 dark:bg-emerald-950 dark:text-emerald-200 dark:border-emerald-700'}">
                  ${res.is_private ? 'Private LB' : 'Public LB'}
                </span>
              ` : ''}
              ${ipBadge ? `
                <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-300 dark:border-emerald-700 text-emerald-950 dark:text-emerald-100 shadow-2xs">
                  <span class="text-[10px] uppercase tracking-wider text-emerald-800 dark:text-emerald-300 font-normal">Private IP</span>
                  <span class="font-mono text-xs font-medium">${ipBadge}</span>
                </div>
              ` : ''}
              ${pubIpBadge ? `
                <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/70 border border-sky-300 dark:border-sky-700 text-sky-950 dark:text-sky-100 shadow-2xs">
                  <span class="text-[10px] uppercase tracking-wider text-sky-800 dark:text-sky-300 font-normal flex items-center gap-1">
                    <i data-lucide="globe" class="w-3.5 h-3.5 text-sky-500"></i> ${workloadKind === 'ALB' ? 'LB IP' : 'Floating IP'}
                  </span>
                  <span class="font-mono text-xs font-medium">${pubIpBadge}</span>
                </div>
              ` : ''}
            </div>

            ${workloadKind === 'ALB' ? this.buildLoadBalancerDetailsHtml(res) : ''}

            ${(nsgBadges || wafBadge) ? `<div class="flex flex-wrap items-center gap-1.5 pt-1">${nsgBadges}${wafBadge}</div>` : ''}

            <!-- Card Footer: Compact Snug Trace Path Action -->
            <div class="pt-1.5 border-t border-slate-200 dark:border-slate-800">
              <button type="button" class="w-full py-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-medium text-xs transition flex items-center justify-center gap-1.5 shadow-2xs"
                onclick="event.stopPropagation(); if (window.flowSimulator) window.flowSimulator.openTracer('${res.id}');"
                title="Trace live routing path from ${this.escape(res.name)} to any destination">
                <i data-lucide="route" class="w-3.5 h-3.5"></i>
                <span>Trace Path</span>
              </button>
            </div>
          </div>
        `;
      }).join('');
    } else {
      workloadsHtml = `<div class="text-xs text-slate-700 dark:text-slate-300 font-normal py-4 text-center border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl">No active compute instances in this subnet</div>`;
    }

    // Route table & Security List quick summaries (list attached RT and SLs clearly)
    const rtName = sub.route_table ? sub.route_table.display_name : 'Default';
    const rtRulesCount = sub.route_table && sub.route_table.rules ? sub.route_table.rules.length : 0;
    const secLists = sub.security_lists || [];
    const slCount = secLists.length || (sub.security_list_ids || []).length;
    const slBadgesHtml = secLists.length > 0
      ? secLists.map(sl => `
          <span class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 text-emerald-950 dark:text-emerald-100 border-2 border-emerald-400 dark:border-emerald-600 cursor-pointer hover:brightness-105 transition shadow-2xs select-none font-medium text-xs shrink-0" 
            onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('security_list', '${sl.id}', this); } else { window.app.openRuleInspector('security_list', '${sl.id}'); }" 
            title="Click to view Security List rules: ${this.escape(sl.display_name)}">
            <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"></i>
            <span class="truncate max-w-[190px]">SL: ${this.escape(sl.display_name)}</span>
          </span>
        `).join('')
      : `<span class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 text-emerald-950 dark:text-emerald-100 border-2 border-emerald-400 dark:border-emerald-600 cursor-pointer hover:brightness-105 transition shadow-2xs select-none font-medium text-xs shrink-0" 
            onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('subnet_sls', '${sub.id}', this); } else { window.app.openRuleInspector('subnet_sls', '${sub.id}'); }">
            <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"></i>
            <span>${slCount} SecLists &rarr;</span>
          </span>`;

    subDiv.innerHTML = `
      <div>
        <!-- 1. SUBNET HEADER & DRAG HANDLE (Slim Normal Letters) -->
        <div class="drag-handle flex items-center justify-between gap-2 mb-2 pb-2 border-b border-slate-200 dark:border-slate-800 cursor-move select-none">
          <div class="flex items-center gap-2 truncate">
            <span class="w-3.5 h-3.5 rounded-full ${isPublic ? 'bg-emerald-500 shadow-md shadow-emerald-500/50' : 'bg-sky-500 shadow-md shadow-sky-500/50'}"></span>
            <span class="font-medium text-base text-slate-900 dark:text-white truncate">${this.escape(sub.display_name)}</span>
          </div>

          <div class="flex items-center gap-1.5">
            <span class="text-xs font-normal font-mono px-2.5 py-0.5 rounded-md border-2 ${badgeClass}">
              ${isPublic ? 'Public' : 'Private'}
            </span>
            <button type="button" onclick="event.stopPropagation(); window.visualizer.resetSubnetLayout('${sub.id}')" 
              class="p-1 rounded bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-normal transition" title="Reset instances in this subnet to default grid">
              <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i>
            </button>
            <span class="drag-handle-badge drag-handle-subnet bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-normal text-xs" title="Drag to adjust subnet placement inside VCN">
              <i data-lucide="grip-vertical" class="w-3.5 h-3.5"></i>
            </span>
          </div>
        </div>
        
        <div class="flex items-center justify-between text-xs mb-2.5 font-normal">
          <span class="font-mono text-xs font-normal text-slate-900 dark:text-white">${sub.cidr_block}</span>
          <span class="text-xs text-slate-700 dark:text-slate-300 font-normal">${sub.availability_domain || 'Regional'}</span>
        </div>

        <!-- 2. SUBNET ROUTE TABLE & SECURITY LISTS RIBBON -->
        <div class="mb-3 p-2 rounded-xl bg-slate-100/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs gap-2 flex-wrap">
          <span id="rt-${sub.route_table ? sub.route_table.id : 'default'}" class="route-table-badge flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/70 text-slate-900 dark:text-amber-100 border-2 border-amber-400 dark:border-amber-600 cursor-pointer hover:brightness-105 transition shadow-2xs select-none"
            onclick="event.stopPropagation(); if (window.hoverInspector) { window.hoverInspector.showImmediate('route_table', '${sub.route_table ? sub.route_table.id : ''}', this); } else { window.app.openRuleInspector('route_table', '${sub.route_table ? sub.route_table.id : ''}'); }"
            title="Click to view rules in Route Table: ${this.escape(rtName)}">
            <i data-lucide="compass" class="w-3.5 h-3.5 text-amber-600 shrink-0"></i>
            <span class="font-medium truncate max-w-[190px]">RT: ${this.escape(rtName)}</span>
            <span class="text-[11px] font-mono px-1.5 py-0.5 rounded bg-amber-200 dark:bg-amber-900 text-amber-950 dark:text-amber-100 font-semibold">${rtRulesCount} rules</span>
          </span>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${slBadgesHtml}
          </div>
        </div>

        <!-- 3. COMPACT WORKLOAD TILES FLEX LAYOUT (Matches Snap 4 across entire UI) -->
        <div class="workloads-grid flex flex-wrap gap-3.5 items-stretch">
          ${workloadsHtml}
        </div>
      </div>
    `;

    return subDiv;
  }

  findResourceByIp(ip) {
    if (!ip || !this.topology) return null;
    const clean = String(ip).split('/')[0].split(':')[0].trim();
    for (const comp of (this.topology.compartments || [])) {
      for (const vcn of (comp.vcns || [])) {
        for (const sub of (vcn.subnets || [])) {
          for (const r of (sub.resources || [])) {
            if (r.kind === 'LOAD_BALANCER') continue;
            const privs = (r.private_ips || []).map(x => String(x).split('/')[0].trim());
            const pubs = (r.public_ips || []).map(x => String(x).split('/')[0].trim());
            if (privs.includes(clean) || pubs.includes(clean)) {
              return r;
            }
          }
        }
      }
    }
    return null;
  }

  buildLoadBalancerDetailsHtml(res) {
    const listeners = res.listeners || [];
    const backendSets = res.backend_sets || [];

    // Map backend_set_name -> listener SSL flag
    const bsSslMap = {};
    listeners.forEach(l => {
      const hasSsl = l.has_ssl || String(l.protocol || '').toUpperCase().includes('HTTPS');
      if (l.default_backend_set_name) {
        bsSslMap[l.default_backend_set_name] = hasSsl;
      }
    });

    const listenersHtml = listeners.length > 0 ? listeners.map((l, idx) => {
      const hasSsl = l.has_ssl || String(l.protocol || '').toUpperCase().includes('HTTPS');
      const sslBadge = hasSsl
        ? `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-400 dark:border-emerald-700 font-bold text-[10px]"><i data-lucide="lock" class="w-3 h-3 text-emerald-600"></i> SSL</span>`
        : `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700 font-semibold text-[10px]"><i data-lucide="unlock" class="w-3 h-3 text-slate-500"></i> Non-SSL</span>`;

      const lDomId = `lb-listener-${res.id}-${idx}`;
      const lPos = this.customPositions[lDomId];
      const lTransform = lPos ? `style="transform: translate(${lPos.x}px, ${lPos.y}px);"` : '';

      return `
        <div id="${lDomId}" ${lTransform}
          class="lb-listener-box draggable-node drag-handle relative flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-orange-50/95 dark:bg-orange-950/40 border-2 border-orange-500 dark:border-orange-400 text-xs shadow-sm cursor-grab active:cursor-grabbing select-none"
          data-bs="${this.escape(l.default_backend_set_name || '')}" data-listener-idx="${idx}"
          title="Drag to move Listener inside Load Balancer">
          <div class="flex items-center gap-1.5 truncate">
            <i data-lucide="grip-vertical" class="w-3.5 h-3.5 text-orange-400 shrink-0"></i>
            <i data-lucide="ear" class="w-3.5 h-3.5 text-orange-600 shrink-0"></i>
            <span class="font-bold text-slate-900 dark:text-white truncate">${this.escape(l.name || 'Listener')}</span>
            <span class="font-mono font-bold text-orange-700 dark:text-orange-300">${l.protocol || 'HTTP'}:${l.port || 80}</span>
          </div>
          ${sslBadge}
          <span class="lb-port-out absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-emerald-500 border border-white dark:border-slate-900"></span>
        </div>
      `;
    }).join('') : '<div class="text-[11px] text-slate-500 italic">No listeners configured</div>';

    const backendSetsHtml = backendSets.length > 0 ? backendSets.map((bs, bsIdx) => {
      const hc = bs.health_check || {};
      const backends = bs.backends || [];
      const policyLabel = bs.policy || 'ROUND_ROBIN';
      const hasSsl = bsSslMap[bs.name] || false;

      // Single line up to 5 backends; divide by 2 into 2 lines ONLY when > 5 backends
      const cols = backends.length > 5 ? Math.ceil(backends.length / 2) : Math.max(1, backends.length);
      const backendsListHtml = backends.length > 0 ? backends.map((b, bIdx) => {
        const st = (b.status || 'UNKNOWN').toUpperCase();
        const stCls = st === 'OK'
          ? 'bg-emerald-100 text-emerald-900 border-emerald-400 dark:bg-emerald-950 dark:text-emerald-200 dark:border-emerald-700'
          : st === 'WARNING'
            ? 'bg-amber-100 text-amber-900 border-amber-400 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-700'
            : st === 'CRITICAL'
              ? 'bg-rose-100 text-rose-900 border-rose-400 dark:bg-rose-950 dark:text-rose-200 dark:border-rose-700'
              : 'bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
        const dotCls = st === 'OK' ? 'bg-emerald-500' : st === 'WARNING' ? 'bg-amber-500' : st === 'CRITICAL' ? 'bg-rose-500' : 'bg-slate-400';

        const matchedVm = this.findResourceByIp(b.ip_address);
        const vmName = matchedVm ? matchedVm.name : 'Backend VM';
        const rawOs = (matchedVm && matchedVm.image_name ? matchedVm.image_name : '').toLowerCase();
        const vmOs = rawOs.includes('windows') ? 'Windows' : (rawOs ? 'Linux' : 'Workload');
        const reasonText = (st === 'CRITICAL' || st === 'WARNING')
          ? (b.health_diagnosis || b.health_reason || (matchedVm && matchedVm.state !== 'RUNNING' ? `VM ${matchedVm.state}` : 'Health check failed'))
          : '';

        const bDomId = `lb-backend-${res.id}-${bsIdx}-${bIdx}`;
        const bPos = this.customPositions[bDomId];
        const bTransform = bPos ? `style="transform: translate(${bPos.x}px, ${bPos.y}px);"` : '';

        return `
          <div id="${bDomId}" ${bTransform}
            onclick="event.stopPropagation(); if (!window.visualizer._justDragged && window.hoverInspector) { window.hoverInspector.showBackendDiagnosis('${res.id}', '${this.escape(bs.name || '')}', '${this.escape(b.ip_address)}', ${b.port}, this); }"
            class="lb-backend-box lb-resizable draggable-node drag-handle relative p-2 rounded-lg bg-white dark:bg-slate-950 border-2 ${st === 'CRITICAL' ? 'border-rose-500 dark:border-rose-500' : 'border-emerald-500 dark:border-emerald-500'} text-[11px] space-y-1 shadow-sm cursor-pointer select-none resize overflow-auto min-w-[140px] hover:shadow-md transition"
            data-bs="${this.escape(bs.name || '')}" data-status="${st}" data-row="${Math.floor(bIdx / cols)}" data-col="${bIdx % cols}"
            title="Click to inspect live OCI logs & root-cause diagnosis, or drag to move/resize">
            <span class="lb-port-in absolute -top-1.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full ${st === 'CRITICAL' ? 'bg-rose-500' : 'bg-emerald-500'} border border-white dark:border-slate-900"></span>
            <div class="flex items-center justify-between gap-1">
              <span class="font-bold text-slate-900 dark:text-white truncate flex items-center gap-1">
                <i data-lucide="grip-vertical" class="w-3 h-3 text-slate-400 shrink-0"></i>
                <span class="truncate">${this.escape(vmName)}</span>
              </span>
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-bold text-[10px] border ${stCls} shrink-0">
                <span class="w-1.5 h-1.5 rounded-full ${dotCls}"></span>
                ${st}
              </span>
            </div>
            <div class="font-mono font-bold ${st === 'CRITICAL' ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'} text-xs">
              ${this.escape(b.ip_address)}:${b.port}
            </div>
            <div class="flex items-center justify-between gap-1 text-[10px] text-slate-600 dark:text-slate-300">
              <span>${hasSsl ? '🔒 SSL' : '🔓 No SSL'}</span>
              <span class="font-mono">HC: ${hc.protocol || 'HTTP'}:${hc.port || b.port}</span>
            </div>
            <div class="text-[10px] font-semibold text-slate-700 dark:text-slate-300">
              OS: <span class="font-bold text-slate-900 dark:text-white">${vmOs}</span>
            </div>
            ${reasonText ? `<div class="text-[10px] font-bold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/60 px-1.5 py-1 rounded border border-rose-300 dark:border-rose-700 leading-snug" title="${this.escape(reasonText)}">${this.escape(reasonText)}</div>` : ''}
          </div>
        `;
      }).join('') : `
        <div id="lb-backend-empty-${res.id}-${bsIdx}"
          class="lb-backend-box col-span-2 relative w-full p-2 rounded-lg bg-white/80 dark:bg-slate-950/60 border border-dashed border-emerald-400 text-[11px] text-slate-600 dark:text-slate-300 text-center"
          data-bs="${this.escape(bs.name || '')}">
          <span class="lb-port-in absolute -top-1.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-emerald-500 border border-white dark:border-slate-900"></span>
          No backend VMs registered yet (HC: ${hc.protocol || 'HTTP'}:${hc.port || 80})
        </div>
      `;

      const bsDomId = `lb-bs-${res.id}-${bsIdx}`;
      const bsPos = this.customPositions[bsDomId];
      const bsTransform = bsPos ? `style="transform: translate(${bsPos.x}px, ${bsPos.y}px);"` : '';

      return `
        <div id="${bsDomId}" ${bsTransform} class="lb-backend-set-box lb-resizable draggable-node p-2.5 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border-2 border-emerald-400 dark:border-emerald-600 space-y-2.5 text-xs resize overflow-auto min-w-[280px]">
          <div class="drag-handle flex items-center justify-between gap-1.5 flex-wrap cursor-grab active:cursor-grabbing">
            <span class="font-bold text-emerald-950 dark:text-emerald-100 truncate flex items-center gap-1">
              <i data-lucide="grip-vertical" class="w-3.5 h-3.5 text-emerald-600 shrink-0"></i>
              <span>Backend Set: ${this.escape(bs.name || 'Backend Set')}</span>
            </span>
            <div class="flex items-center gap-1.5">
              <span class="px-1.5 py-0.5 rounded bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-200 border border-violet-300 dark:border-violet-700 font-mono font-bold text-[10px]">${this.escape(policyLabel)}</span>
              ${hc.protocol ? `<span class="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 font-mono text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">HC ${hc.protocol}:${hc.port || 80}</span>` : ''}
            </div>
          </div>
          <!-- 2-Line Backend Grid (split evenly into 2 rows) with wide channels for non-crossing flows -->
          <div class="grid gap-x-5 gap-y-6 pt-1" style="grid-template-columns: repeat(${cols}, minmax(0, 1fr));">
            ${backendsListHtml}
          </div>
        </div>
      `;
    }).join('') : '<div class="text-[11px] text-slate-500 italic">No backend sets configured</div>';

    return `
      <div class="lb-flow-container relative pt-2 border-t border-orange-200 dark:border-orange-900/50">
        <!-- SVG layer ABOVE card backgrounds (z-30) so green curved flow lines are always clearly visible -->
        <svg class="lb-flow-svg absolute inset-0 w-full h-full pointer-events-none z-30 overflow-visible"></svg>

        <!-- Top Box: Listeners (Orange/Red) -->
        <div class="relative z-20">
          <div class="text-[10px] font-bold uppercase tracking-wider text-orange-700 dark:text-orange-400 mb-1">Listeners (${listeners.length})</div>
          <div class="lb-listeners-row flex flex-wrap justify-center gap-2">${listenersHtml}</div>
        </div>

        <!-- Visual Flow Channel -->
        <div class="h-10"></div>

        <!-- Bottom Box: Backend Set & Individual Green Backend VMs (2 lines) -->
        <div class="relative z-20 space-y-2">
          ${backendSetsHtml}
        </div>
      </div>
    `;
  }

  renderLoadBalancerFlows() {
    const containers = document.querySelectorAll('.lb-flow-container');
    containers.forEach(container => {
      const svg = container.querySelector('.lb-flow-svg');
      if (!svg) return;
      svg.innerHTML = '';

      const cRect = container.getBoundingClientRect();
      if (!cRect.width || !cRect.height) return;

      const scale = this.scale || 1;
      const w = cRect.width / scale;
      const h = cRect.height / scale;
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

      const listeners = container.querySelectorAll('.lb-listener-box');
      const backends = container.querySelectorAll('.lb-backend-box');

      listeners.forEach(lEl => {
        const lPort = lEl.querySelector('.lb-port-out') || lEl;
        const lRect = lPort.getBoundingClientRect();
        const lBs = lEl.getAttribute('data-bs') || '';
        const x1 = (lRect.left + lRect.width / 2 - cRect.left) / scale;
        const y1 = (lRect.top + lRect.height / 2 - cRect.top) / scale;

        backends.forEach(bEl => {
          const bBs = bEl.getAttribute('data-bs') || '';
          if (lBs && bBs && lBs !== bBs) return;

          const bPort = bEl.querySelector('.lb-port-in') || bEl;
          const bRect = bPort.getBoundingClientRect();
          const x2 = (bRect.left + bRect.width / 2 - cRect.left) / scale;
          const y2 = (bRect.top + bRect.height / 2 - cRect.top) / scale;

          const row = parseInt(bEl.getAttribute('data-row') || '0', 10);
          const col = parseInt(bEl.getAttribute('data-col') || '0', 10);
          const bStatus = (bEl.getAttribute('data-status') || 'UNKNOWN').toUpperCase();
          const bBoxRect = bEl.getBoundingClientRect();
          const bLeft = (bBoxRect.left - cRect.left) / scale;
          const bRight = (bBoxRect.right - cRect.left) / scale;

          if (bStatus === 'CRITICAL') {
            // Broken red flow stopping before the CRITICAL backend with a clear 'X' break marker
            const t = 0.62;
            const xBreak = x1 + (x2 - x1) * t;
            const yBreak = y1 + (y2 - y1) * t;
            const dy = yBreak - y1;
            const dBreak = `M ${x1} ${y1} C ${x1} ${y1 + dy * 0.55}, ${xBreak} ${yBreak - dy * 0.35}, ${xBreak} ${yBreak}`;

            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', dBreak);
            path.setAttribute('fill', 'none');
            path.setAttribute('stroke', '#ef4444');
            path.setAttribute('stroke-width', '1.8');
            path.setAttribute('stroke-dasharray', '4, 4');
            svg.appendChild(path);

            // Red 'X' break circle
            const grp = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            const circ = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            circ.setAttribute('cx', xBreak);
            circ.setAttribute('cy', yBreak);
            circ.setAttribute('r', '7');
            circ.setAttribute('fill', '#ef4444');
            circ.setAttribute('stroke', '#ffffff');
            circ.setAttribute('stroke-width', '1.5');
            const xPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            xPath.setAttribute('d', `M ${xBreak - 3} ${yBreak - 3} L ${xBreak + 3} ${yBreak + 3} M ${xBreak + 3} ${yBreak - 3} L ${xBreak - 3} ${yBreak + 3}`);
            xPath.setAttribute('stroke', '#ffffff');
            xPath.setAttribute('stroke-width', '1.6');
            xPath.setAttribute('stroke-linecap', 'round');
            grp.appendChild(circ);
            grp.appendChild(xPath);
            svg.appendChild(grp);
            return;
          }

          let d = '';
          if (row === 0) {
            const dy = y2 - y1;
            d = `M ${x1} ${y1} C ${x1} ${y1 + dy * 0.55}, ${x2} ${y2 - dy * 0.45}, ${x2} ${y2}`;
          } else {
            // Intelligent non-crossing channel routing around Row 0 instances
            let xChan;
            if (col === 0) {
              xChan = Math.max(6, bLeft - 10);
            } else {
              xChan = Math.min(w - 6, bRight + 10);
            }
            const yEntry = y1 + 14;
            const yCorridor = y2 - 12;
            d = `M ${x1} ${y1} C ${xChan} ${yEntry}, ${xChan} ${yCorridor - 16}, ${xChan} ${yCorridor} S ${x2} ${yCorridor}, ${x2} ${y2}`;
          }

          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', d);
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', '#10b981');
          path.setAttribute('stroke-width', '1.8');
          path.setAttribute('stroke-dasharray', '5, 4');
          path.setAttribute('class', 'animated-flow-line opacity-95');
          path.style.animationDuration = '2.4s';
          svg.appendChild(path);
        });
      });
    });
  }

  attachLbResizeObservers() {
    if (this._lbResizeObserver) {
      this._lbResizeObserver.disconnect();
    }
    if (typeof ResizeObserver === 'undefined') return;
    this._lbResizeObserver = new ResizeObserver(() => {
      if (!this._lbResizeRaf) {
        this._lbResizeRaf = requestAnimationFrame(() => {
          this.renderLoadBalancerFlows();
          this.renderEdges();
          this._lbResizeRaf = null;
        });
      }
    });
    document.querySelectorAll('.lb-resizable').forEach(el => {
      this._lbResizeObserver.observe(el);
    });
  }

  createIpsecElement(ipsec, defaultX, defaultY) {
    const el = document.createElement('div');
    el.id = `ipsec-${ipsec.id}`;
    el.className = 'draggable-node gateway-node absolute w-[480px] rounded-2xl border-2 border-emerald-500 dark:border-emerald-400 bg-white/98 dark:bg-[#161a26]/98 p-3 shadow-xl z-20 select-none';
    el.style.left = `${defaultX}px`;
    el.style.top = `${defaultY}px`;
    el.setAttribute('data-node-id', `ipsec-${ipsec.id}`);

    const pos = this.customPositions[el.id];
    if (pos) {
      el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }

    const tunnels = ipsec.tunnels || [];
    const staticRoutes = ipsec.static_routes || [];

    const tunnelsHtml = tunnels.length > 0 ? tunnels.map((t, i) => {
      const st = (t.status || 'UNKNOWN').toUpperCase();
      const isUp = st === 'UP';
      const stCls = isUp
        ? 'bg-emerald-100 text-emerald-950 border-emerald-400 dark:bg-emerald-950 dark:text-emerald-200 dark:border-emerald-700'
        : 'bg-rose-100 text-rose-950 border-rose-400 dark:bg-rose-950 dark:text-rose-200 dark:border-rose-700';
      const routingType = (t.routing || 'STATIC').toUpperCase();
      const routingCls = routingType === 'BGP'
        ? 'bg-sky-100 text-sky-950 border-sky-400 dark:bg-sky-950 dark:text-sky-200 dark:border-sky-700'
        : 'bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-700';
      const bgp = t.bgp_session_info;

      return `
        <div class="p-2 rounded-xl bg-slate-50 dark:bg-slate-900/90 border border-slate-300 dark:border-slate-700 space-y-1 text-xs">
          <div class="flex items-center justify-between gap-1">
            <span class="font-bold text-slate-950 dark:text-white flex items-center gap-1 truncate">
              <span class="w-2 h-2 rounded-full shrink-0 ${isUp ? 'bg-emerald-500' : 'bg-rose-500'}"></span>
              <span class="truncate">${this.escape(t.display_name || `Tunnel ${i + 1}`)}</span>
            </span>
            <div class="flex items-center gap-1 shrink-0">
              <span class="px-1.5 py-0.5 rounded font-bold text-[10px] border ${routingCls}">${routingType}</span>
              <span class="px-1.5 py-0.5 rounded font-bold text-[10px] border ${stCls}">${st}</span>
            </div>
          </div>
          <div class="text-[11px] font-mono space-y-0.5 pt-0.5">
            <div class="flex items-center justify-between gap-1">
              <span class="text-[10px] text-slate-500 font-sans font-semibold">OCI VPN:</span>
              <span class="font-bold text-indigo-700 dark:text-indigo-300">${this.escape(t.vpn_ip || 'N/A')}</span>
            </div>
            <div class="flex items-center justify-between gap-1">
              <span class="text-[10px] text-slate-500 font-sans font-semibold">CPE IP:</span>
              <span class="font-bold text-slate-950 dark:text-white">${this.escape(t.cpe_ip || ipsec.cpe_ip || 'N/A')}</span>
            </div>
          </div>
          ${bgp && routingType === 'BGP' ? `
            <div class="text-[10px] font-mono text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 px-1.5 py-0.5 rounded border border-sky-200 dark:border-sky-800 truncate">
              BGP: ${bgp.bgp_state || 'DOWN'} | ASN ${bgp.customer_bgp_asn || '-'}
            </div>
          ` : ''}
        </div>
      `;
    }).join('') : '<div class="col-span-2 text-xs text-slate-500 italic py-1">No tunnel telemetry available.</div>';

    const routesHtml = staticRoutes.length > 0
      ? staticRoutes.map(r => `<span class="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-700 font-mono text-xs font-bold text-amber-950 dark:text-amber-200">${this.escape(r)}</span>`).join('')
      : '<span class="text-xs text-slate-500 italic">BGP Dynamic / None</span>';

    el.innerHTML = `
      <div class="drag-handle flex items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-200 dark:border-slate-800 cursor-grab active:cursor-grabbing">
        <div class="flex items-center gap-2 truncate">
          <div class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-500/30 shrink-0">
            <i data-lucide="shield-alert" class="w-4 h-4"></i>
          </div>
          <div class="truncate flex items-center gap-2">
            <span class="font-bold text-sm text-slate-950 dark:text-white truncate">${this.escape(ipsec.display_name)}</span>
            <span class="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-700">IPsec VPN</span>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="font-mono font-bold text-xs px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white" title="Remote CPE: ${this.escape(ipsec.cpe_name || 'CPE')}">
            CPE: ${this.escape(ipsec.cpe_ip || 'N/A')}
          </span>
          <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-200 border border-emerald-400 dark:border-emerald-700">${this.escape(ipsec.lifecycle_state || 'AVAILABLE')}</span>
        </div>
      </div>

      <!-- Compact Side-by-Side Tunnels (Tunnel 1 & Tunnel 2) -->
      <div class="grid grid-cols-2 gap-2 mb-2">
        ${tunnelsHtml}
      </div>

      <!-- Advertised / Static Routes -->
      <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-800 text-xs flex-wrap">
        <span class="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">Advertised / Static Routes:</span>
        <div class="flex flex-wrap gap-1">${routesHtml}</div>
      </div>

      <!-- Bottom Port Anchor connecting down to Central DRG -->
      <div id="ipsec-port-${ipsec.id}" class="att-port-dot absolute -bottom-2.5 left-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-30">
        <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
      </div>
    `;

    return el;
  }

  getNearestDrgPort(drgId, sourceEl, drgEl) {
    const portIds = [
      `drg-port-t-${drgId}`,
      `drg-port-b-${drgId}`,
      `drg-port-l-${drgId}`,
      `drg-port-r-${drgId}`
    ];
    if (!sourceEl) return document.getElementById(portIds[0]) || drgEl;
    const sRect = sourceEl.getBoundingClientRect();
    const sx = sRect.left + sRect.width / 2;
    const sy = sRect.top + sRect.height / 2;

    let bestPort = null;
    let bestDist = Infinity;
    for (const pid of portIds) {
      const pEl = document.getElementById(pid);
      if (!pEl) continue;
      const pRect = pEl.getBoundingClientRect();
      const px = pRect.left + pRect.width / 2;
      const py = pRect.top + pRect.height / 2;
      const dist = Math.hypot(px - sx, py - sy);
      if (dist < bestDist) {
        bestDist = dist;
        bestPort = pEl;
      }
    }
    return bestPort || drgEl;
  }

  renderEdges() {
    if (!this.topology) return;
    this.svg.innerHTML = '';

    const existingCloud = document.getElementById('public-internet-cloud-node');
    if (existingCloud) existingCloud.remove();

    const containerRect = this.container.getBoundingClientRect();

    // Identify if an active live trace routes through DRG Attachments so we reuse & animate the exact existing DRG link
    const isTraceAllowed = this.activeChain && this.activeChain.isLiveTrace === true && this.activeChain.isAllowed !== false;
    const activeSrcAttId = (isTraceAllowed && this.activeChain.drgId) ? (this.activeChain.sourceGwId || this.activeChain.gatewayId) : null;
    const activeDstAttId = (isTraceAllowed && this.activeChain.drgId) ? this.activeChain.destGwId : null;

    // 1. Draw Direct DRG Transit Connections (VCN DRG Attachment Badge <--> Central DRG Hub)
    // Symmetrically connects each VCN from its specific DRG Attachment badge dot directly to its Central DRG port
    const vcnElements = document.querySelectorAll('.vcn-spoke-card');
    vcnElements.forEach(vcnEl => {
      const vcnId = vcnEl.getAttribute('data-vcn-id');
      const vcn = this.getVcnById(vcnId);
      if (!vcn) return;

      const drgAtts = (vcn.gateways || []).filter(g => g.gateway_type === 'drg_attachments' || g.gateway_type === 'drgs');
      drgAtts.forEach(att => {
        const drgId = att.drg_id;
        const drgEl = (drgId ? document.getElementById(`drg-hub-${drgId}`) : null) || document.querySelector('.centralized-drg-hub');
        const attBadge = document.getElementById(`gw-${att.id}`);

        if (drgEl && (attBadge || vcnEl)) {
          const vcnRect = vcnEl.getBoundingClientRect();
          const targetDrgId = drgEl.getAttribute('data-drg-id') || drgId;
          const drgRect = drgEl.getBoundingClientRect();

          const attRect = attBadge ? attBadge.getBoundingClientRect() : vcnRect;
          const attCenterX = attRect.left + attRect.width / 2;
          const attCenterY = attRect.top + attRect.height / 2;
          const drgCenterX = drgRect.left + drgRect.width / 2;
          const drgCenterY = drgRect.top + drgRect.height / 2;

          const dx = drgCenterX - attCenterX;
          const dy = drgCenterY - attCenterY;

          // Select matching ports on both ends (Attachment green dot <--> DRG perimeter green port)
          const attPort = document.getElementById(`att-port-${att.id}`);
          let sourcePort = attPort || attBadge || vcnEl;
          let targetPort = null;

          // Check if any intervening VCN obstacle exists between this attachment badge and DRG Hub
          const allVcns = Array.from(document.querySelectorAll('.vcn-spoke-card'));
          let obsVcn = null;
          let obsBox = null;
          const p1x = attCenterX - containerRect.left;
          const p1y = attCenterY - containerRect.top;
          const p2x = drgCenterX - containerRect.left;
          const p2y = drgCenterY - containerRect.top;

          for (const otherVcn of allVcns) {
            if (otherVcn === vcnEl) continue;
            const r = otherVcn.getBoundingClientRect();
            const bx1 = r.left - containerRect.left;
            const bx2 = r.right - containerRect.left;
            const by1 = r.top - containerRect.top;
            const by2 = r.bottom - containerRect.top;

            if (this.lineIntersectsBox(p1x, p1y, p2x, p2y, bx1 + 10, by1 + 10, bx2 - 10, by2 - 10)) {
              obsVcn = otherVcn;
              obsBox = { bx1, bx2, by1, by2 };
              break;
            }
          }

          if (obsBox) {
            // When an obstacle VCN is between source and DRG:
            // Route around outer flank and terminate strictly at perimeter port facing incoming path
            const detourOnRight = p2x >= (obsBox.bx1 + obsBox.bx2) / 2;
            if (detourOnRight) {
              // Approaches DRG from the right: connect strictly to right port drg-port-r on the DRG perimeter
              targetPort = document.getElementById(`drg-port-r-${targetDrgId}`) || drgEl;
            } else {
              // Approaches DRG from the left: connect strictly to left port drg-port-l on the DRG perimeter
              targetPort = document.getElementById(`drg-port-l-${targetDrgId}`) || drgEl;
            }
          } else {
            // Direct line of sight: intelligently connect to the nearest of the 4 DRG perimeter dots
            targetPort = this.getNearestDrgPort(targetDrgId, sourcePort, drgEl);
          }

          // Direct smooth, vivid stick transit curve between green attachment point and Central DRG green port
          // If this attachment is part of an active trace, animate & highlight THIS SAME curve rather than creating a duplicate!
          const isTracedDrgLeg = (att.id === activeSrcAttId || att.id === activeDstAttId);
          this.drawCurve(
            sourcePort,
            targetPort,
            containerRect,
            isTracedDrgLeg ? '#10b981' : '#0284c7',
            isTracedDrgLeg ? 3.0 : 2.2,
            isTracedDrgLeg,
            att.display_name,
            `curve-${att.id}`,
            vcnRect,
            vcnEl
          );
        }
      });
    });

    // 2. Draw LPG Peering & IPsec VPN connections
    (this.topology.edges || []).forEach(edge => {
      if (edge.type === 'LPG_PEERING') {
        const srcEl = document.getElementById(`gw-${edge.source_id}`);
        const tgtEl = document.getElementById(`gw-${edge.target_id}`);
        if (srcEl && tgtEl) {
          this.drawCurve(srcEl, tgtEl, containerRect, '#a855f7', 1.8, false, 'LPG Peering');
        }
      } else if (edge.type === 'IPSEC_VPN') {
        const drgEl = document.getElementById(`drg-hub-${edge.source_id}`);
        const ipsecPort = document.getElementById(`ipsec-port-${edge.target_id}`) || document.getElementById(`ipsec-${edge.target_id}`);
        if (drgEl && ipsecPort) {
          // Intelligently connect to the nearest of the 4 DRG perimeter dots
          const drgPort = this.getNearestDrgPort(edge.source_id, ipsecPort, drgEl);
          const r1 = ipsecPort.getBoundingClientRect();
          const r2 = drgPort.getBoundingClientRect();
          const x1 = r1.left + r1.width / 2 - containerRect.left;
          const y1 = r1.top + r1.height / 2 - containerRect.top;
          const x2 = r2.left + r2.width / 2 - containerRect.left;
          const y2 = r2.top + r2.height / 2 - containerRect.top;

          const midX = (x1 + x2) / 2;
          const sagY = Math.max(y1, y2) + 45;
          const dStr = y1 < y2
            ? `M ${x1} ${y1} C ${x1} ${sagY}, ${x2} ${sagY - 90}, ${x2} ${y2}`
            : `M ${x1} ${y1} C ${midX} ${y1 + 40}, ${midX} ${y2 - 40}, ${x2} ${y2}`;
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', dStr);
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', '#10b981');
          path.setAttribute('stroke-width', '2.0');
          path.setAttribute('stroke-dasharray', '5, 4');
          path.setAttribute('class', 'animated-flow-line opacity-95');
          path.style.animationDuration = '2.4s';
          this.svg.appendChild(path);
        }
      }
    });

    // Also sync Load Balancer internal Listener -> Backend VM green flows on every edge render/drag
    this.renderLoadBalancerFlows();

    // 3. Draw Active End-to-End Traffic Chain (ONLY when explicitly validated via Live Flow Tracer)
    if (this.activeChain && this.activeChain.isLiveTrace === true) {
      // Remove any previously rendered blocker indicators
      document.querySelectorAll('.blocked-x-indicator, .vnic-status-indicator').forEach(el => el.remove());

      const chain = this.activeChain;
      const srcId = chain.sourceId || chain.resId;
      const srcSubId = chain.sourceSubId || chain.subId;
      const srcGwId = chain.sourceGwId || chain.gatewayId;
      const drgHubId = chain.drgId;
      const dstGwId = chain.destGwId;
      const dstSubId = chain.destSubId;
      const dstId = chain.destId;

      const srcVmEl = srcId ? document.getElementById(`res-${srcId}`) : null;
      const srcSubEl = srcSubId ? document.getElementById(`subnet-${srcSubId}`) : null;
      const srcGwEl = srcGwId ? document.getElementById(`gw-${srcGwId}`) : null;
      const drgHubEl = drgHubId ? document.getElementById(`drg-hub-${drgHubId}`) : null;
      const dstGwEl = dstGwId ? document.getElementById(`gw-${dstGwId}`) : null;
      const dstSubEl = dstSubId ? document.getElementById(`subnet-${dstSubId}`) : null;
      const dstVmEl = dstId ? document.getElementById(`res-${dstId}`) : null;

      const srcVcnEl = srcGwEl ? srcGwEl.closest('.vcn-spoke-card') : null;
      const dstVcnEl = dstGwEl ? dstGwEl.closest('.vcn-spoke-card') : null;

      // When traffic is BLOCKED: strictly suppress green flow line (no lines cutting across VM cards)
      if (chain.isAllowed !== false) {
        const srcVmPort = (srcId ? document.getElementById(`vm-port-${srcId}`) : null) || srcVmEl;
        const dstVmPort = (dstId ? document.getElementById(`vm-port-${dstId}`) : null) || dstVmEl;

        // Leg 1: Source VM Top Port -> Source Gateway (or direct route to Dest VM Top Port)
        if (srcVmPort && srcGwEl) {
          const srcGwPort = document.getElementById(`att-port-${srcGwId}`) || srcGwEl;
          this.drawCurve(srcVmPort, srcGwPort, containerRect, '#10b981', 2.6, true, 'Next-Hop', null, null, srcVcnEl);
        } else if (srcVmPort && dstVmPort && !srcGwEl && !dstGwEl) {
          // Direct intra-subnet or local VCN path
          this.drawCurve(srcVmPort, dstVmPort, containerRect, '#10b981', 2.6, true, 'Direct Route');
        }

        // Note: Leg 2 (Source DRG Attachment -> DRG) and Leg 3 (DRG -> Dest DRG Attachment)
        // automatically reuse & animate the exact existing DRG attachment curves rendered in Step 1 above!

        // Leg 4: Destination DRG Attachment -> Destination VM Top Port (or Subnet)
        if (dstGwEl && dstVmPort) {
          const dstGwPort = document.getElementById(`att-port-${dstGwId}`) || dstGwEl;
          this.drawCurve(dstGwPort, dstVmPort, containerRect, '#10b981', 2.6, true, 'Target VM', null, null, dstVcnEl);
        } else if (dstGwEl && dstSubEl) {
          const dstGwPort = document.getElementById(`att-port-${dstGwId}`) || dstGwEl;
          this.drawCurve(dstGwPort, dstSubEl, containerRect, '#10b981', 2.6, true, 'Target Subnet', null, null, dstVcnEl);
        }

        // External / OSN Egress Flow: Add target cloud node ~140px directly ABOVE the active Gateway (SGW, NAT, or IGW)
        const isExternalEgress = srcGwEl && !drgHubEl && !dstGwEl && !dstVmEl;
        if (isExternalEgress) {
          const srcGwPort = document.getElementById(`att-port-${srcGwId}`) || srcGwEl;
          const gwRect = srcGwPort.getBoundingClientRect();
          const gridRect = this.grid.getBoundingClientRect();

          const gwCenterX = (gwRect.left + gwRect.width / 2 - gridRect.left) / this.scale;
          const gwTopY = (gwRect.top - gridRect.top) / this.scale;

          const isSgw = chain.sourceGwType === 'service_gateways';
          const isNat = chain.sourceGwType === 'nat_gateways';
          const targetSubLabel = chain.destFqdn
            ? `${chain.destFqdn} (${chain.destIp || ''})`
            : (chain.destIp || (isSgw ? 'Oracle Services Network' : '0.0.0.0/0'));

          const nodeTitle = isSgw ? 'Oracle Services Network' : 'Public Internet';
          const nodeSubtitle = isSgw
            ? `${targetSubLabel} (OSN Private)`
            : isNat
              ? `${targetSubLabel} (via NAT)`
              : `${targetSubLabel} (Direct Egress)`;
          const borderCls = isSgw ? 'border-amber-500 dark:border-amber-400' : 'border-rose-500 dark:border-rose-400';
          const iconBgCls = isSgw ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30';
          const subTextCls = isSgw ? 'text-amber-700 dark:text-amber-300' : 'text-rose-600 dark:text-rose-400';
          const iconName = isSgw ? 'cloud' : 'globe';

          const cloudWidth = 240;
          const cloudNode = document.createElement('div');
          cloudNode.id = 'public-internet-cloud-node';
          cloudNode.className = `absolute z-40 flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-white/98 dark:bg-[#161a26]/98 border-2 ${borderCls} text-slate-900 dark:text-white shadow-xl select-none`;
          cloudNode.style.width = `${cloudWidth}px`;
          cloudNode.style.left = `${gwCenterX - cloudWidth / 2}px`;
          cloudNode.style.top = `${gwTopY - 140}px`;

          cloudNode.innerHTML = `
            <div class="w-9 h-9 rounded-xl ${iconBgCls} border flex items-center justify-center shrink-0 shadow-2xs">
              <i data-lucide="${iconName}" class="w-5 h-5"></i>
            </div>
            <div class="truncate">
              <div class="font-medium text-sm leading-tight text-slate-900 dark:text-white">${nodeTitle}</div>
              <div class="text-xs font-mono font-normal ${subTextCls} truncate" title="${this.escape(nodeSubtitle)}">${this.escape(nodeSubtitle)}</div>
            </div>
            <!-- Ingress point dot at bottom edge of Cloud node matching Gateway anchor style -->
            <div id="cloud-ingress-port" class="att-port-dot absolute -bottom-2.5 left-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 shadow-md flex items-center justify-center z-30" title="Target Egress Point">
              <span class="w-1.5 h-1.5 rounded-full bg-white"></span>
            </div>
          `;
          this.grid.appendChild(cloudNode);
          if (window.lucide) window.lucide.createIcons();

          // Flow Leg 2: From Gateway top anchor dot directly up into the target cloud bottom point
          const cloudPort = document.getElementById('cloud-ingress-port') || cloudNode;
          this.drawCurve(srcGwPort, cloudPort, containerRect, '#10b981', 2.8, true, isSgw ? 'OSN Egress' : 'Internet Egress', null, null, srcVcnEl);
        }
      }

      // Visual Blocker Badge and Soft Faded Red Indicator where traffic was dropped
      if (chain.isAllowed === false) {
        let blockedTarget = null;
        if (chain.blockedElementId) {
          blockedTarget = document.getElementById(chain.blockedElementId);
        }
        if (!blockedTarget && chain.blockedStage === 'ROUTE_TABLE') {
          blockedTarget = srcSubEl ? srcSubEl.querySelector('.route-table-badge') : null;
        }
        if (!blockedTarget) {
          blockedTarget = dstSubEl || dstGwEl || srcGwEl || srcSubEl || srcVmEl;
        }

        if (blockedTarget) {
          blockedTarget.classList.add('ring-2', 'ring-rose-500/80', 'bg-rose-500/10', 'shadow-md');
          const blockerBadge = document.createElement('div');
          blockerBadge.className = 'blocked-x-indicator absolute -top-3.5 right-3 z-40 flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-600 text-white text-[11px] font-normal shadow-lg border-2 border-white dark:border-slate-900 select-none';
          blockerBadge.innerHTML = `
            <svg class="w-3 h-3 stroke-current stroke-2 fill-none" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg>
            <span>BLOCKED: ${chain.blockedStage || 'Dropped'}</span>
          `;
          blockerBadge.title = chain.blockedReason || 'Traffic was blocked at this network stage';
          blockedTarget.style.position = 'relative';
          blockedTarget.appendChild(blockerBadge);
        }
      }

      // Inactive / Unresponsive VM Badge (Red pointed dot at VNIC level)
      if (chain.isAllowed === true && chain.isDestUnresponsive && dstVmEl) {
        const vnicBadge = document.createElement('div');
        vnicBadge.className = 'vnic-status-indicator absolute -top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 px-3 py-1 rounded-full bg-rose-600 text-white text-xs font-medium shadow-xl border-2 border-white dark:border-slate-900 select-none';
        vnicBadge.innerHTML = `
          <span class="w-2.5 h-2.5 rounded-full bg-white animate-ping"></span>
          <span>• VNIC Inactive: VM ${chain.destVmState || 'STOPPED'}</span>
        `;
        vnicBadge.title = `Network path allowed through OCI fabric to VNIC, but instance is in ${chain.destVmState || 'STOPPED'} state and not responding.`;
        dstVmEl.style.position = 'relative';
        dstVmEl.appendChild(vnicBadge);
      } else if (chain.isAllowed === true && dstVmEl) {
        const vnicBadge = document.createElement('div');
        vnicBadge.className = 'vnic-status-indicator absolute -top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-medium shadow-xl border-2 border-white dark:border-slate-900 select-none';
        vnicBadge.innerHTML = `
          <svg class="w-3.5 h-3.5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
          <span>✓ Delivered to VNIC</span>
        `;
        dstVmEl.style.position = 'relative';
        dstVmEl.appendChild(vnicBadge);
      }
    }
  }

  drawCurve(srcEl, tgtEl, containerRect, color, strokeWidth = 2.0, isTraffic = false, label = null, edgeKey = null, vcnRect = null, srcVcnEl = null) {
    const srcRect = srcEl.getBoundingClientRect();
    const tgtRect = tgtEl.getBoundingClientRect();

    const isSrcPort = srcEl.classList && (srcEl.classList.contains('att-port-dot') || srcEl.classList.contains('drg-perimeter-port') || (srcEl.id && (srcEl.id.startsWith('vcn-port-') || srcEl.id.startsWith('drg-port-') || srcEl.id.startsWith('att-port-'))));
    const isTgtPort = tgtEl.classList && (tgtEl.classList.contains('att-port-dot') || tgtEl.classList.contains('drg-perimeter-port') || (tgtEl.id && (tgtEl.id.startsWith('vcn-port-') || tgtEl.id.startsWith('drg-port-') || tgtEl.id.startsWith('att-port-'))));

    let x1, y1, x2, y2;

    if (isSrcPort) {
      x1 = srcRect.left + srcRect.width / 2 - containerRect.left;
      y1 = srcRect.top + srcRect.height / 2 - containerRect.top;
    } else {
      // Attach to badge/card boundary perimeter
      if (tgtRect.left >= srcRect.right - 12) {
        x1 = srcRect.right - containerRect.left;
        y1 = srcRect.top + srcRect.height / 2 - containerRect.top;
      } else if (tgtRect.right <= srcRect.left + 12) {
        x1 = srcRect.left - containerRect.left;
        y1 = srcRect.top + srcRect.height / 2 - containerRect.top;
      } else if (tgtRect.top >= srcRect.bottom - 12) {
        x1 = srcRect.left + srcRect.width / 2 - containerRect.left;
        y1 = srcRect.bottom - containerRect.top;
      } else {
        x1 = srcRect.left + srcRect.width / 2 - containerRect.left;
        y1 = srcRect.top - containerRect.top;
      }
    }

    if (isTgtPort) {
      x2 = tgtRect.left + tgtRect.width / 2 - containerRect.left;
      y2 = tgtRect.top + tgtRect.height / 2 - containerRect.top;
    } else {
      if (tgtRect.left >= srcRect.right - 12) {
        x2 = tgtRect.left - containerRect.left;
        y2 = tgtRect.top + tgtRect.height / 2 - containerRect.top;
      } else if (tgtRect.right <= srcRect.left + 12) {
        x2 = tgtRect.right - containerRect.left;
        y2 = tgtRect.top + tgtRect.height / 2 - containerRect.top;
      } else if (tgtRect.top >= srcRect.bottom - 12) {
        x2 = tgtRect.left + tgtRect.width / 2 - containerRect.left;
        y2 = tgtRect.top - containerRect.top;
      } else {
        x2 = tgtRect.left + tgtRect.width / 2 - containerRect.left;
        y2 = tgtRect.bottom - containerRect.top;
      }
    }

    let cx1, cy1, cx2, cy2;
    const dx = x2 - x1;
    const dy = y2 - y1;

    // Obstacle Avoidance: Ensure the transit flow curve NEVER crosses over or near any intervening third-party VCN
    const allVcns = Array.from(document.querySelectorAll('.vcn-spoke-card'));
    let obsBox = null;
    const sourceVcn = srcVcnEl || (srcEl.closest ? srcEl.closest('.vcn-spoke-card') : null);
    const targetVcn = tgtEl.closest ? tgtEl.closest('.vcn-spoke-card') : null;

    for (const vcnNode of allVcns) {
      // Neither source VCN nor destination VCN can ever be an obstacle to its own connection!
      if (sourceVcn && vcnNode === sourceVcn) continue;
      if (targetVcn && vcnNode === targetVcn) continue;

      const r = vcnNode.getBoundingClientRect();
      const bx1 = r.left - containerRect.left;
      const bx2 = r.right - containerRect.left;
      const by1 = r.top - containerRect.top;
      const by2 = r.bottom - containerRect.top;

      // Only check interior intersection so open transit channels beside VCNs are never misclassified as obstacles
      if (this.lineIntersectsBox(x1, y1, x2, y2, bx1 + 10, by1 + 10, bx2 - 10, by2 - 10)) {
        obsBox = { bx1, bx2, by1, by2 };
        break;
      }
    }

    let pathData = '';
    let pillPos = null;

    const isSrcAttPort = srcEl.id && (srcEl.id.startsWith('att-port-') || srcEl.classList.contains('att-port-dot'));
    const isTgtAttPort = tgtEl.id && (tgtEl.id.startsWith('att-port-') || tgtEl.classList.contains('att-port-dot'));
    const isSrcDrgPort = srcEl.id && (srcEl.id.startsWith('drg-port-') || srcEl.classList.contains('centralized-drg-hub') || Boolean(srcEl.closest && srcEl.closest('.centralized-drg-hub')));
    const isTgtDrgPort = tgtEl.id && (tgtEl.id.startsWith('drg-port-') || tgtEl.classList.contains('centralized-drg-hub') || Boolean(tgtEl.closest && tgtEl.closest('.centralized-drg-hub')));

    if (obsBox && !isSrcDrgPort && !isTgtDrgPort) {
      // An intervening third-party VCN was detected in the direct path!
      // Gracefully arch above the obstacle using a smooth cubic Bezier
      const detourY = Math.min(y1, y2, obsBox.by1) - 50;
      cx1 = x1 + dx * 0.25;
      cy1 = detourY;
      cx2 = x2 - dx * 0.25;
      cy2 = detourY;
      pillPos = { x: (x1 + x2) / 2, y: detourY };
    } else {
      // Direct connection (no intervening obstacle): graceful directional Bezier curve
      if (isTgtDrgPort) {
        // Exits source gateway attachment upward
        cx1 = x1;
        cy1 = y1 - Math.max(35, Math.min(85, Math.abs(dy) * 0.3));

        // Approaches Central DRG perimeter port strictly from outside the circle (never penetrates DRG interior)
        if (tgtEl.id.includes('-b-')) {
          cx2 = x2;
          cy2 = Math.min(y1 - 15, Math.max(y2, y2 + Math.min(35, Math.abs(dy) * 0.2)));
        } else if (tgtEl.id.includes('-t-')) {
          cx2 = x2;
          cy2 = Math.max(y1 + 15, Math.min(y2, y2 - Math.min(35, Math.abs(dy) * 0.2)));
        } else if (tgtEl.id.includes('-l-')) {
          cx2 = x2 - Math.max(40, Math.min(95, Math.abs(dx) * 0.35));
          cy2 = y2;
        } else if (tgtEl.id.includes('-r-')) {
          cx2 = x2 + Math.max(40, Math.min(95, Math.abs(dx) * 0.35));
          cy2 = y2;
        } else {
          cx2 = x2;
          cy2 = y2;
        }
      } else if (isSrcDrgPort) {
        // Exits Central DRG perimeter port strictly outward
        if (srcEl.id.includes('-b-')) {
          cx1 = x1;
          cy1 = Math.min(y2 - 15, Math.max(y1, y1 + Math.min(35, Math.abs(dy) * 0.2)));
        } else if (srcEl.id.includes('-t-')) {
          cx1 = x1;
          cy1 = Math.max(y2 + 15, Math.min(y1, y1 - Math.min(35, Math.abs(dy) * 0.2)));
        } else if (srcEl.id.includes('-l-')) {
          cx1 = x1 - Math.max(40, Math.min(95, Math.abs(dx) * 0.35));
          cy1 = y1;
        } else if (srcEl.id.includes('-r-')) {
          cx1 = x1 + Math.max(40, Math.min(95, Math.abs(dx) * 0.35));
          cy1 = y1;
        } else {
          cx1 = x1;
          cy1 = y1;
        }

        if (isTgtAttPort) {
          // Enter destination gateway attachment gracefully from above
          cx2 = x2;
          cy2 = y2 - Math.max(35, Math.min(85, Math.abs(dy) * 0.3));
        } else {
          cx2 = x2;
          cy2 = y2 - Math.max(25, Math.min(55, Math.abs(dy) * 0.25));
        }
      } else if (isSrcAttPort && (tgtEl.closest && tgtEl.closest('.resource-card, .node-card') || (tgtEl.id && (tgtEl.id.startsWith('res-') || tgtEl.id.startsWith('subnet-'))))) {
        // Intra-VCN: From Gateway attachment down to destination VM / Subnet
        cx1 = x1;
        cy1 = y1 + Math.max(25, Math.min(75, Math.abs(dy) * 0.3));
        cx2 = x2;
        cy2 = y2 - Math.max(25, Math.min(75, Math.abs(dy) * 0.3));
      } else if (isTgtAttPort && (srcEl.closest && srcEl.closest('.resource-card, .node-card') || (srcEl.id && (srcEl.id.startsWith('res-') || srcEl.id.startsWith('subnet-'))))) {
        // Intra-VCN: From source VM / Subnet up to Gateway attachment
        cx1 = x1;
        cy1 = y1 - Math.max(25, Math.min(75, Math.abs(dy) * 0.3));
        cx2 = x2;
        cy2 = y2 + Math.max(25, Math.min(75, Math.abs(dy) * 0.3));
      } else if (tgtEl.id === 'cloud-ingress-port' || tgtEl.id === 'public-internet-cloud-node') {
        // Direct upward flow into Public Cloud node
        cx1 = x1;
        cy1 = y1 - Math.abs(dy) * 0.45;
        cx2 = x2;
        cy2 = y2 + Math.abs(dy) * 0.25;
      } else if (isSrcAttPort) {
        // General top anchor arch
        const archHeight = Math.max(70, Math.min(180, Math.abs(dx) * 0.3 + Math.abs(dy) * 0.2));
        cx1 = x1 + dx * 0.15;
        cy1 = y1 - archHeight;
        cx2 = x2 - dx * 0.25;
        cy2 = Math.min(y2 - 20, y1 - archHeight * 0.45);
      } else if (Math.abs(dx) >= Math.abs(dy)) {
        const dist = dx * 0.45;
        cx1 = x1 + dist;
        cy1 = y1;
        cx2 = x2 - dist;
        cy2 = y2;
      } else {
        const dist = dy * 0.45;
        cx1 = x1;
        cy1 = y1 + dist;
        cx2 = x2;
        cy2 = y2 - dist;
      }

      // Apply interactive custom waypoint offset if dragged
      if (edgeKey && this.customPositions[edgeKey]) {
        const off = this.customPositions[edgeKey];
        cx1 += off.x;
        cy1 += off.y;
        cx2 += off.x;
        cy2 += off.y;
      }
    }

    // Absolute Safety Bounds: prevent any curve from plunging down or looping erratically (Image 4)
    const minY = Math.min(y1, y2) - 80;
    const maxY = Math.max(y1, y2) + 30;
    cy1 = Math.max(minY, Math.min(maxY, cy1));
    cy2 = Math.max(minY, Math.min(maxY, cy2));

    pathData = `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`;

    // Group container for hit-area, animated flow line, and hover-activated label pill
    const edgeGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    edgeGroup.setAttribute('class', 'flow-edge-group');
    if (edgeKey) edgeGroup.setAttribute('data-edge-key', edgeKey);

    // 1. Invisible wide hit area for effortless mouse hover targeting
    const hitPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    hitPath.setAttribute('d', pathData);
    hitPath.setAttribute('fill', 'none');
    hitPath.setAttribute('stroke', 'transparent');
    hitPath.setAttribute('stroke-width', '24');
    hitPath.setAttribute('class', 'flow-hit-area');
    edgeGroup.appendChild(hitPath);

    // 2. Visible animated flow line
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(strokeWidth || 2.2));
    path.setAttribute('stroke-dasharray', isTraffic ? '6, 4' : '6, 4');
    path.setAttribute('class', 'animated-flow-line opacity-90');
    edgeGroup.appendChild(path);

    // 3. Clear, High-Contrast Attachment Label Pill (Shows only on mouse hover)
    if (label) {
      const cleanLabel = String(label).length > 44 ? String(label).substring(0, 42) + '...' : String(label);
      const textWidth = Math.max(120, cleanLabel.length * 7.2 + 36);

      let mx, my;

      if (pillPos) {
        mx = pillPos.x;
        my = pillPos.y;
      } else {
        let t = 0.5;
        if (vcnRect) {
          const vcnRight = vcnRect.right - containerRect.left;
          const vcnLeft = vcnRect.left - containerRect.left;

          if (x2 >= x1) {
            const openMidX = (vcnRight + x2) / 2;
            const targetX = Math.max(vcnRight + textWidth / 2 + 15, Math.min(x2 - textWidth / 2 - 15, openMidX));
            if (Math.abs(x2 - x1) > 10) {
              t = (targetX - x1) / (x2 - x1);
              t = Math.max(0.18, Math.min(0.82, t));
            }
          } else {
            const openMidX = (x2 + vcnLeft) / 2;
            const targetX = Math.max(x2 + textWidth / 2 + 15, Math.min(vcnLeft - textWidth / 2 - 15, openMidX));
            if (Math.abs(x2 - x1) > 10) {
              t = (targetX - x1) / (x2 - x1);
              t = Math.max(0.18, Math.min(0.82, t));
            }
          }
        }

        const mt = 1 - t;
        mx = mt * mt * mt * x1 + 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t * x2;
        my = mt * mt * mt * y1 + 3 * mt * mt * t * cy1 + 3 * mt * t * t * cy2 + t * t * t * y2;

        // Ensure pill NEVER touches or straddles VCN top border (min 38px clearance)
        if (srcVcnEl) {
          const vcnR = srcVcnEl.getBoundingClientRect();
          const vTopY = vcnR.top - containerRect.top;
          const vLeftX = vcnR.left - containerRect.left;
          const vRightX = vcnR.right - containerRect.left;

          if (mx >= vLeftX - 20 && mx <= vRightX + 20) {
            if (Math.abs(my - vTopY) < 32) {
              my = y2 < vTopY ? vTopY - 38 : vTopY + 38;
            }
          }
        }
      }

      // Apply interactive custom waypoint offset if user dragged this specific pill
      if (edgeKey && this.customPositions[edgeKey]) {
        const off = this.customPositions[edgeKey];
        mx += off.x;
        my += off.y;
      }

      // Ensure attachment label pill NEVER overlaps the DRG Hub perimeter or text
      const drgHubEl = document.querySelector('.centralized-drg-hub');
      if (drgHubEl) {
        const dhRect = drgHubEl.getBoundingClientRect();
        const dhCenterX = dhRect.left + dhRect.width / 2 - containerRect.left;
        const dhCenterY = dhRect.top + dhRect.height / 2 - containerRect.top;
        const minSafeDist = dhRect.width / 2 + textWidth / 2 + 20;

        const distToDrg = Math.hypot(mx - dhCenterX, my - dhCenterY);
        if (distToDrg < minSafeDist) {
          const angle = Math.atan2(my - dhCenterY, mx - dhCenterX);
          mx = dhCenterX + Math.cos(angle) * minSafeDist;
          my = dhCenterY + Math.sin(angle) * minSafeDist;
        }
      }

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'attachment-label-pill select-none cursor-move');
      if (edgeKey) g.setAttribute('data-edge-key', edgeKey);

      const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bgRect.setAttribute('x', String(mx - textWidth / 2));
      bgRect.setAttribute('y', String(my - 13));
      bgRect.setAttribute('width', String(textWidth));
      bgRect.setAttribute('height', '26');
      bgRect.setAttribute('rx', '13');
      bgRect.setAttribute('class', 'fill-white dark:fill-[#0f172a] stroke-sky-500 shadow-xl');
      bgRect.setAttribute('stroke-width', '1.8');

      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', String(mx));
      text.setAttribute('y', String(my + 4.5));
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('class', 'text-xs font-normal fill-sky-900 dark:fill-sky-200 pointer-events-none');
      text.textContent = cleanLabel;

      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = `Attachment: ${label} (Drag to adjust curve, double-click to snap reset)`;
      g.appendChild(title);

      g.appendChild(bgRect);
      g.appendChild(text);
      edgeGroup.appendChild(g);
    }

    // Link hovering on the source element (e.g. gateway node) to reveal this edge's attachment pill
    if (srcEl && edgeKey) {
      srcEl.addEventListener('mouseenter', () => edgeGroup.classList.add('is-hovered'));
      srcEl.addEventListener('mouseleave', () => edgeGroup.classList.remove('is-hovered'));
    }

    this.svg.appendChild(edgeGroup);
  }

  toggleDrgPanel(drgId, defaultTab = 'attachments') {
    const panel = document.getElementById(`drg-rts-panel-${drgId}`);
    const chevron = document.getElementById(`drg-chevron-${drgId}`);
    if (!panel) return;

    const isHidden = panel.classList.contains('hidden');
    if (isHidden) {
      panel.classList.remove('hidden');
      if (chevron) chevron.classList.add('rotate-180');
      this.switchDrgTab(drgId, defaultTab);
    } else {
      panel.classList.add('hidden');
      if (chevron) chevron.classList.remove('rotate-180');
    }
    if (window.lucide) window.lucide.createIcons();
  }

  toggleDrgRouteTables(drgId) {
    this.toggleDrgPanel(drgId, 'routes');
  }

  switchDrgTab(drgId, tab) {
    const attTabBtn = document.getElementById(`drg-tab-btn-att-${drgId}`);
    const rtsTabBtn = document.getElementById(`drg-tab-btn-rts-${drgId}`);
    const detTabBtn = document.getElementById(`drg-tab-btn-details-${drgId}`);
    const attContent = document.getElementById(`drg-tab-content-att-${drgId}`);
    const rtsContent = document.getElementById(`drg-tab-content-rts-${drgId}`);
    const detContent = document.getElementById(`drg-tab-content-details-${drgId}`);

    [attTabBtn, rtsTabBtn, detTabBtn].forEach(b => {
      b?.classList.remove('bg-sky-500', 'text-white');
      b?.classList.add('text-slate-600', 'dark:text-slate-400');
    });
    [attContent, rtsContent, detContent].forEach(c => c?.classList.add('hidden'));

    if (tab === 'attachments') {
      attContent?.classList.remove('hidden');
      attTabBtn?.classList.add('bg-sky-500', 'text-white');
      attTabBtn?.classList.remove('text-slate-600', 'dark:text-slate-400');
    } else if (tab === 'routing') {
      rtsContent?.classList.remove('hidden');
      rtsTabBtn?.classList.add('bg-sky-500', 'text-white');
      rtsTabBtn?.classList.remove('text-slate-600', 'dark:text-slate-400');
    } else if (tab === 'details') {
      detContent?.classList.remove('hidden');
      detTabBtn?.classList.add('bg-sky-500', 'text-white');
      detTabBtn?.classList.remove('text-slate-600', 'dark:text-slate-400');
    }
    if (window.lucide) window.lucide.createIcons();
  }

  filterDrgAttachments(drgId, query) {
    const q = (query || '').toLowerCase().trim();
    const list = document.getElementById(`drg-att-list-${drgId}`);
    if (!list) return;

    list.querySelectorAll('.drg-att-row').forEach(row => {
      const text = row.getAttribute('data-search') || '';
      row.style.display = (!q || text.includes(q)) ? 'flex' : 'none';
    });
  }

  filterDrgRoutes(drgId, query) {
    const q = (query || '').toLowerCase().trim();
    const list = document.getElementById(`drg-rts-list-${drgId}`);
    if (!list) return;

    list.querySelectorAll('.drg-rule-row').forEach(row => {
      const text = row.getAttribute('data-search') || '';
      row.style.display = (!q || text.includes(q)) ? 'flex' : 'none';
    });
  }

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[m]);
  }
}
