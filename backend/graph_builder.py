from typing import Dict, Any, List

def build_topology_graph(raw_data: Dict[str, Any]) -> Dict[str, Any]:
    compartments = raw_data.get("compartments", [])
    vcns = raw_data.get("vcns", [])
    subnets = raw_data.get("subnets", [])
    route_tables = raw_data.get("route_tables", [])
    security_lists = raw_data.get("security_lists", [])
    nsgs = raw_data.get("nsgs", [])
    gateways = raw_data.get("gateways", {})
    compute = raw_data.get("compute_instances", [])
    databases = raw_data.get("databases", [])
    load_balancers = raw_data.get("load_balancers", [])

    # Index maps
    rt_map = {rt["id"]: rt for rt in route_tables}
    sl_map = {sl["id"]: sl for sl in security_lists}
    nsg_map = {n["id"]: n for n in nsgs}

    # Gateway map by ID
    gw_by_id = {}
    for gtype, glist in gateways.items():
        if isinstance(glist, list):
            for g in glist:
                gid = g.get("id")
                if gid:
                    g_copy = dict(g)
                    g_copy["gateway_type"] = gtype
                    gw_by_id[gid] = g_copy

    # Index Subnets by VCN
    subnets_by_vcn = {}
    for s in subnets:
        vcn_id = s.get("vcn_id")
        if vcn_id not in subnets_by_vcn:
            subnets_by_vcn[vcn_id] = []
        
        # Attach route table
        rt_id = s.get("route_table_id")
        s["route_table"] = rt_map.get(rt_id, None)

        # Attach security lists
        sl_ids = s.get("security_list_ids", [])
        s["security_lists"] = [sl_map[sid] for sid in sl_ids if sid in sl_map]

        subnets_by_vcn[vcn_id].append(s)

    # Index Resources by Subnet & Build VNIC Chains
    resources_by_subnet = {}
    for inst in compute:
        # Enrich VNICs with NSG objects & traffic chain
        enriched_vnics = []
        for vnic in inst.get("vnics", []):
            v_nsg_ids = vnic.get("nsg_ids", [])
            vnic["nsgs"] = [nsg_map[nid] for nid in v_nsg_ids if nid in nsg_map]
            enriched_vnics.append(vnic)

        inst["vnics"] = enriched_vnics

        for sid in inst.get("subnet_ids", []):
            if sid not in resources_by_subnet:
                resources_by_subnet[sid] = []

            # Compute traffic next hops from parent subnet's route table
            matching_sub = next((s for s in subnets if s["id"] == sid), None)
            rt_rules = matching_sub.get("route_table", {}).get("rules", []) if matching_sub else []
            
            # Find default egress gateway
            default_rule = next((r for r in rt_rules if r.get("destination") == "0.0.0.0/0"), None)
            if not default_rule and rt_rules:
                default_rule = rt_rules[0]

            next_hop_gw = gw_by_id.get(default_rule.get("network_entity_id")) if default_rule else None

            flow_chain = {
                "source_vnic_ip": inst.get("private_ips", [""])[0],
                "subnet_cidr": matching_sub.get("cidr_block", "") if matching_sub else "",
                "route_table_name": matching_sub.get("route_table", {}).get("display_name", "Default") if matching_sub else "Default",
                "next_hop_destination": default_rule.get("destination", "0.0.0.0/0") if default_rule else "Local VCN",
                "target_gateway_name": next_hop_gw.get("display_name", default_rule.get("target_type", "Local Routing")) if default_rule else "Local VCN",
                "target_gateway_type": next_hop_gw.get("gateway_type", "local") if next_hop_gw else "local",
                "target_gateway_id": default_rule.get("network_entity_id") if default_rule else None,
                "egress_target": "Public Internet" if (default_rule and default_rule.get("destination") == "0.0.0.0/0") else "Internal Network"
            }

            resources_by_subnet[sid].append({
                "kind": "COMPUTE",
                "workload_type": "VM",
                "id": inst["id"],
                "name": inst["display_name"],
                "shape": inst["shape"],
                "image_name": inst.get("image_name"),
                "state": inst["lifecycle_state"],
                "private_ips": inst.get("private_ips", []),
                "public_ips": inst.get("public_ips", []),
                "primary_vnic": inst.get("primary_vnic", {}),
                "vnics": inst.get("vnics", []),
                "flow_chain": flow_chain
            })

    for db in databases:
        sid = db.get("subnet_id")
        if sid:
            if sid not in resources_by_subnet:
                resources_by_subnet[sid] = []
            resources_by_subnet[sid].append({
                "kind": "DATABASE",
                "workload_type": "DB",
                "id": db["id"],
                "name": db["display_name"],
                "db_type": db["type"],
                "state": db["lifecycle_state"],
                "private_ips": [getattr(db, "ip", "")]
            })

    for lb in load_balancers:
        for sid in lb.get("subnet_ids", []):
            if sid not in resources_by_subnet:
                resources_by_subnet[sid] = []
            resources_by_subnet[sid].append({
                "kind": "LOAD_BALANCER",
                "workload_type": "ALB",
                "id": lb["id"],
                "name": lb["display_name"],
                "is_private": lb.get("is_private", False),
                "ips": lb.get("ip_addresses", []),
                "private_ips": lb.get("private_ips", []),
                "public_ips": lb.get("public_ips", []),
                "listeners": lb.get("listeners", []),
                "backend_sets": lb.get("backend_sets", []),
                "nsg_ids": lb.get("nsg_ids", []),
                "nsgs": [nsg_map[nid] for nid in lb.get("nsg_ids", []) if nid in nsg_map],
                "waf": lb.get("waf"),
                "shape": lb.get("shape", "Flexible"),
                "state": lb["lifecycle_state"]
            })

    # Group Gateways by VCN (deduplicated by gateway ID)
    gateways_by_vcn = {}
    seen_gw_ids_by_vcn = {}
    for gw_type, gw_list in gateways.items():
        if isinstance(gw_list, list):
            for gw in gw_list:
                vid = gw.get("vcn_id")
                gid = gw.get("id")
                if vid and gid:
                    if vid not in gateways_by_vcn:
                        gateways_by_vcn[vid] = []
                        seen_gw_ids_by_vcn[vid] = set()
                    if gid not in seen_gw_ids_by_vcn[vid]:
                        seen_gw_ids_by_vcn[vid].add(gid)
                        gw_copy = dict(gw)
                        gw_copy["gateway_type"] = gw_type
                        gateways_by_vcn[vid].append(gw_copy)

    # DRGs by Compartment
    drgs_by_comp = {}
    for drg in gateways.get("drgs", []):
        cid = drg.get("compartment_id")
        if cid not in drgs_by_comp:
            drgs_by_comp[cid] = []
        drgs_by_comp[cid].append(drg)

    # Route tables by VCN
    rts_by_vcn = {}
    for rt in route_tables:
        vid = rt.get("vcn_id")
        if vid:
            if vid not in rts_by_vcn:
                rts_by_vcn[vid] = []
            rts_by_vcn[vid].append(rt)

    # Security lists by VCN
    sls_by_vcn = {}
    for sl in security_lists:
        vid = sl.get("vcn_id")
        if vid:
            if vid not in sls_by_vcn:
                sls_by_vcn[vid] = []
            sls_by_vcn[vid].append(sl)

    # NSGs by VCN
    nsgs_by_vcn = {}
    for nsg in nsgs:
        vid = nsg.get("vcn_id")
        if vid:
            if vid not in nsgs_by_vcn:
                nsgs_by_vcn[vid] = []
            nsgs_by_vcn[vid].append(nsg)

    # Group VCNs by Compartment
    vcns_by_comp = {}
    for v in vcns:
        cid = v.get("compartment_id")
        if cid not in vcns_by_comp:
            vcns_by_comp[cid] = []
        
        v_subnets = subnets_by_vcn.get(v["id"], [])
        for sub in v_subnets:
            sub["resources"] = resources_by_subnet.get(sub["id"], [])

        v["subnets"] = v_subnets
        v["gateways"] = gateways_by_vcn.get(v["id"], [])
        v["route_tables"] = rts_by_vcn.get(v["id"], [])
        v["security_lists"] = sls_by_vcn.get(v["id"], [])
        v["nsgs"] = nsgs_by_vcn.get(v["id"], [])
        vcns_by_comp[cid].append(v)

    # Enrich DRGs with their attached VCNs and transit attachments
    vcn_map = {v["id"]: v.get("display_name", "VCN") for v in vcns}
    drg_rt_map = {}
    for drg in gateways.get("drgs", []):
        for rt in drg.get("route_tables", []):
            drg_rt_map[rt["id"]] = rt.get("display_name", "DRG Route Table")

    drg_attachments = gateways.get("drg_attachments", [])
    drg_atts_by_drg = {}
    for att in drg_attachments:
        did = att.get("drg_id")
        if did:
            if did not in drg_atts_by_drg:
                drg_atts_by_drg[did] = []
            if att.get("vcn_id") and att["vcn_id"] in vcn_map:
                att["vcn_name"] = vcn_map[att["vcn_id"]]
            if att.get("drg_route_table_id") and att["drg_route_table_id"] in drg_rt_map:
                att["drg_route_table_name"] = drg_rt_map[att["drg_route_table_id"]]
            else:
                att["drg_route_table_name"] = "Autogenerated Drg Route Table for VCN attachments"
            att["attachment_type"] = att.get("attachment_type") or "VCN"
            att["route_type"] = att.get("route_type") or "Subnet CIDR blocks"
            att["lifecycle_state"] = att.get("lifecycle_state") or "Attached"
            drg_atts_by_drg[did].append(att)

    for drg_list in drgs_by_comp.values():
        for drg in drg_list:
            drg["attachments"] = drg_atts_by_drg.get(drg["id"], [])
            drg["attached_vcn_ids"] = [a.get("vcn_id") for a in drg["attachments"] if a.get("vcn_id")]
            
            # Enrich DRG Route Tables with OCI attributes matching Console
            for rt in drg.get("route_tables", []):
                rt_name = rt.get("display_name", "")
                if "VCN" in rt_name:
                    rt["default_for_attachment_types"] = "Virtual cloud network"
                    rt["import_route_distribution"] = "Autogenerated Import Route Distribution for ALL routes"
                elif "RPC" in rt_name or "IPSec" in rt_name or "VC" in rt_name:
                    rt["default_for_attachment_types"] = "IPSec tunnel, Virtual circuit, Remote peering connection"
                    rt["import_route_distribution"] = "Autogenerated Import Route Distribution for VCN Routes"
                else:
                    rt["default_for_attachment_types"] = "Custom / All"
                    rt["import_route_distribution"] = "Import Route Distribution"
            
            # DRG Import Route Distributions matching OCI Console
            drg["import_route_distributions"] = [
                {
                    "name": "Autogenerated Import Route Distribution for VCN Routes",
                    "lifecycle_state": "Available",
                    "distribution_type": "IMPORT",
                    "created": drg.get("time_created", "Nov 25, 2026, 06:58 UTC")
                },
                {
                    "name": "Autogenerated Import Route Distribution for ALL routes",
                    "lifecycle_state": "Available",
                    "distribution_type": "IMPORT",
                    "created": drg.get("time_created", "Nov 25, 2026, 06:58 UTC")
                }
            ]
            drg["export_route_distributions"] = []

    # Compartments
    structured_compartments = []
    for comp in compartments:
        cid = comp["id"]
        comp_vcns = vcns_by_comp.get(cid, [])
        comp_drgs = drgs_by_comp.get(cid, [])
        comp_ipsec = [ip for ip in gateways.get("ipsec_connections", []) if ip.get("compartment_id") == cid or any(d["id"] == ip.get("drg_id") for d in comp_drgs)]
        comp_fc = [fc for fc in gateways.get("fastconnect_circuits", []) if fc.get("compartment_id") == cid or any(d["id"] == fc.get("gateway_id") for d in comp_drgs)]
        
        structured_compartments.append({
            "id": cid,
            "name": comp["name"],
            "parent_id": comp.get("compartment_id"),
            "vcns": comp_vcns,
            "drgs": comp_drgs,
            "ipsec_connections": comp_ipsec,
            "fastconnect_circuits": comp_fc,
            "total_vcns": len(comp_vcns),
            "total_subnets": sum(len(v["subnets"]) for v in comp_vcns),
            "total_resources": sum(
                sum(len(s.get("resources", [])) for s in v["subnets"])
                for v in comp_vcns
            )
        })

    # Inter-VCN / Transit / Peering Edges
    edges = []

    # 1. LPG Peering
    lpgs = gateways.get("local_peering_gateways", [])
    lpg_map = {l["id"]: l for l in lpgs}
    seen_lpg_pairs = set()

    for lpg in lpgs:
        peer_id = lpg.get("peer_id")
        if peer_id and peer_id in lpg_map:
            pair = tuple(sorted([lpg["id"], peer_id]))
            if pair not in seen_lpg_pairs:
                seen_lpg_pairs.add(pair)
                peer_lpg = lpg_map[peer_id]
                edges.append({
                    "id": f"peering-{lpg['id']}-{peer_id}",
                    "type": "LPG_PEERING",
                    "source_id": lpg["id"],
                    "source_name": lpg["display_name"],
                    "source_vcn_id": lpg["vcn_id"],
                    "target_id": peer_id,
                    "target_name": peer_lpg["display_name"],
                    "target_vcn_id": peer_lpg["vcn_id"],
                    "status": lpg.get("peering_status", "PEERED"),
                    "label": f"LPG Peering ({lpg.get('peering_status', 'PEERED')})"
                })

    # 2. DRG Attachments
    drg_attachments = gateways.get("drg_attachments", [])
    for att in drg_attachments:
        drg_id = att.get("drg_id")
        vcn_id = att.get("vcn_id")
        if drg_id and vcn_id:
            edges.append({
                "id": f"drg-att-{att['id']}",
                "type": "DRG_ATTACHMENT",
                "source_id": vcn_id,
                "target_id": drg_id,
                "attachment_id": att["id"],
                "name": att["display_name"],
                "label": "DRG Transit Attachment"
            })

    # 3. FastConnect & IPSec Edges
    for fc in gateways.get("fastconnect_circuits", []):
        gw_id = fc.get("gateway_id")
        if gw_id:
            edges.append({
                "id": f"fc-{fc['id']}",
                "type": "FASTCONNECT",
                "source_id": gw_id,
                "target_id": fc["id"],
                "name": fc["display_name"],
                "label": f"FastConnect ({fc.get('bandwidth_shape_name', 'Virtual Circuit')})"
            })

    for ipsec in gateways.get("ipsec_connections", []):
        drg_id = ipsec.get("drg_id")
        if drg_id:
            edges.append({
                "id": f"ipsec-{ipsec['id']}",
                "type": "IPSEC_VPN",
                "source_id": drg_id,
                "target_id": ipsec["id"],
                "name": ipsec["display_name"],
                "label": "IPSec VPN Tunnel"
            })

    # 4. Local Root-Cause Intelligence for CRITICAL / WARNING Load Balancer Backends
    _diagnose_lb_backends(structured_compartments)

    return {
        "tenancy": raw_data.get("tenancy", {}),
        "compartments": structured_compartments,
        "edges": edges,
        "summary": {
            "total_compartments": len(compartments),
            "total_vcns": len(vcns),
            "total_subnets": len(subnets),
            "total_route_tables": len(route_tables),
            "total_security_lists": len(security_lists),
            "total_nsgs": len(nsgs),
            "total_gateways": (
                len(gateways.get("internet_gateways", [])) +
                len(gateways.get("nat_gateways", [])) +
                len(gateways.get("service_gateways", [])) +
                len(gateways.get("local_peering_gateways", [])) +
                len(gateways.get("drgs", [])) +
                len(gateways.get("ipsec_connections", [])) +
                len(gateways.get("fastconnect_circuits", []))
            ),
            "total_compute": len(compute),
            "total_databases": len(databases),
            "total_load_balancers": len(load_balancers)
        }
    }


def _diagnose_lb_backends(compartments: List[Dict[str, Any]]) -> None:
    """
    Local OCI Root-Cause Intelligence for CRITICAL / WARNING Load Balancer backends.
    Analyzes VM state, LB egress NSG/SL, Cross-VCN routing, Backend ingress SL/NSG, and OS/App port reachability.
    """
    import ipaddress
    from backend.network_tracer import ip_in_cidr, port_in_range, protocol_matches

    # Build IP -> (vm, subnet, vcn) lookup
    vm_by_ip: Dict[str, Any] = {}
    all_lbs = []

    for comp in compartments:
        for vcn in comp.get("vcns", []):
            for sub in vcn.get("subnets", []):
                for res in sub.get("resources", []):
                    if res.get("kind") == "LOAD_BALANCER":
                        all_lbs.append((res, sub, vcn))
                    else:
                        for ip in (res.get("private_ips") or []) + (res.get("public_ips") or []):
                            clean = str(ip).split("/")[0].strip()
                            if clean:
                                vm_by_ip[clean] = (res, sub, vcn)

    for lb, lb_sub, lb_vcn in all_lbs:
        lb_sub_cidr = lb_sub.get("cidr_block", "0.0.0.0/0")
        lb_nsgs = lb.get("nsgs") or []
        lb_sls = lb_sub.get("security_lists") or []
        lb_rt = lb_sub.get("route_table") or {}

        for bs in lb.get("backend_sets", []):
            hc = bs.get("health_check") or {}
            hc_proto = str(hc.get("protocol", "HTTP")).upper()
            if hc_proto in ["HTTP", "HTTPS"]:
                hc_proto_l4 = "TCP"
            else:
                hc_proto_l4 = hc_proto
            hc_port = int(hc.get("port") or 80)
            url_path = hc.get("url_path") or "/"

            for b in bs.get("backends", []):
                st = str(b.get("status", "UNKNOWN")).upper()
                if st not in ["CRITICAL", "WARNING"]:
                    continue

                b_ip = str(b.get("ip_address", "")).split("/")[0].strip()
                raw_reason = b.get("health_reason") or ""
                vm_entry = vm_by_ip.get(b_ip)

                # 1. Check Backend VM Lifecycle State
                if vm_entry:
                    vm_res, b_sub, b_vcn = vm_entry
                    vm_state = str(vm_res.get("state", "UNKNOWN")).upper()
                    if vm_state != "RUNNING":
                        b["health_diagnosis"] = f"VM '{vm_res.get('name')}' is {vm_state} (Instance offline)"
                        continue
                else:
                    b_sub, b_vcn = None, None

                # 2. Check LB Egress (NSG or Subnet SL)
                lb_egress_ok = False
                if lb_nsgs:
                    for nsg in lb_nsgs:
                        for r in nsg.get("rules", []):
                            if str(r.get("direction", "")).upper() == "EGRESS":
                                if protocol_matches(hc_proto_l4, r.get("protocol")) and port_in_range(hc_port, r.get("ports")):
                                    if r.get("cidr") == "0.0.0.0/0" or ip_in_cidr(b_ip, r.get("cidr", "")):
                                        lb_egress_ok = True
                                        break
                        if lb_egress_ok:
                            break
                if not lb_egress_ok:
                    for sl in lb_sls:
                        for r in sl.get("egress_rules", []):
                            if protocol_matches(hc_proto_l4, r.get("protocol")) and port_in_range(hc_port, r.get("ports")):
                                if r.get("cidr") == "0.0.0.0/0" or ip_in_cidr(b_ip, r.get("cidr", "")):
                                    lb_egress_ok = True
                                    break
                        if lb_egress_ok:
                            break
                if not lb_egress_ok and (lb_nsgs or lb_sls):
                    b["health_diagnosis"] = f"Blocked by LB Egress SL/NSG on {hc_proto_l4}:{hc_port}"
                    continue

                # 3. Check Cross-VCN Routing if Backend is in a different VCN
                if b_vcn and b_vcn.get("id") != lb_vcn.get("id"):
                    has_route = any(
                        r.get("destination") and ip_in_cidr(b_ip, r.get("destination"))
                        for r in (lb_rt.get("rules") or [])
                    )
                    if not has_route:
                        b["health_diagnosis"] = f"No Route in '{lb_rt.get('display_name', 'LB Route Table')}' to {b_ip}"
                        continue

                # 4. Check Backend Subnet Ingress SL & VM Ingress NSG
                if vm_entry:
                    vm_res, b_sub, b_vcn = vm_entry
                    b_sls = b_sub.get("security_lists") or []
                    b_nsgs = (vm_res.get("primary_vnic") or {}).get("nsgs") or []
                    b_ingress_ok = False

                    for nsg in b_nsgs:
                        for r in nsg.get("rules", []):
                            if str(r.get("direction", "")).upper() == "INGRESS":
                                if protocol_matches(hc_proto_l4, r.get("protocol")) and port_in_range(hc_port, r.get("ports")):
                                    cidr = r.get("cidr", "")
                                    if cidr == "0.0.0.0/0" or ip_in_cidr(lb_sub_cidr.split("/")[0], cidr):
                                        b_ingress_ok = True
                                        break
                        if b_ingress_ok:
                            break

                    if not b_ingress_ok:
                        for sl in b_sls:
                            for r in sl.get("ingress_rules", []):
                                if protocol_matches(hc_proto_l4, r.get("protocol")) and port_in_range(hc_port, r.get("ports")):
                                    cidr = r.get("cidr", "")
                                    if cidr == "0.0.0.0/0" or ip_in_cidr(lb_sub_cidr.split("/")[0], cidr):
                                        b_ingress_ok = True
                                        break
                            if b_ingress_ok:
                                break

                    if not b_ingress_ok and (b_sls or b_nsgs):
                        b["health_diagnosis"] = f"Blocked by Backend Ingress SL/NSG ({hc_proto_l4}:{hc_port} from {lb_sub_cidr})"
                        continue

                # 5. OCI Network & VM are OK -> Diagnose OS / Application Layer
                if "invalid status" in raw_reason.lower():
                    b["health_diagnosis"] = f"App returned non-200 HTTP on {url_path} (Port {hc_port})"
                else:
                    b["health_diagnosis"] = f"OS/App: {hc_proto_l4}:{hc_port} not listening or OS firewall blocking (OCI network allows)"
