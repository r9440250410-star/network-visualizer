import ipaddress
import json
import socket
import time
import urllib.request
from urllib.parse import urlparse
from typing import Dict, Any, Optional, List, Tuple

_OCI_IP_RANGES_CACHE: Dict[str, Any] = {"data": None, "fetched_at": 0.0}
_OCI_IP_RANGES_TTL = 3600  # 1 hour cache of live Oracle official public_ip_ranges.json


def get_live_oci_public_ip_ranges() -> Optional[Dict[str, Any]]:
    """Fetch live official Oracle Cloud Public IP Ranges JSON (zero hardcoded IPs)."""
    now = time.time()
    if _OCI_IP_RANGES_CACHE["data"] is not None and (now - _OCI_IP_RANGES_CACHE["fetched_at"]) < _OCI_IP_RANGES_TTL:
        return _OCI_IP_RANGES_CACHE["data"]
    try:
        req = urllib.request.Request(
            "https://docs.oracle.com/iaas/tools/public_ip_ranges.json",
            headers={"User-Agent": "OCI-Network-Visualizer/1.0"}
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            _OCI_IP_RANGES_CACHE["data"] = data
            _OCI_IP_RANGES_CACHE["fetched_at"] = now
            return data
    except Exception:
        return _OCI_IP_RANGES_CACHE["data"]


def match_oci_service_cidr(ip_str: str, service_label: str, region: str) -> Optional[int]:
    """
    Check if ip_str belongs to an OCI Service CIDR (SERVICE_CIDR_BLOCK) in the given region
    using live Oracle public_ip_ranges.json. Returns the matched CIDR prefixlen or None.
    """
    data = get_live_oci_public_ip_ranges()
    if not data:
        return None
    label_lower = (service_label or "").lower()
    want_obj_storage = "objectstorage" in label_lower

    best_prefix = None
    for reg_entry in data.get("regions", []):
        if region and reg_entry.get("region") != region:
            continue
        for cidr_entry in reg_entry.get("cidrs", []):
            tags = [t.upper() for t in cidr_entry.get("tags", [])]
            if want_obj_storage:
                if "OBJECT_STORAGE" not in tags:
                    continue
            else:
                if "OSN" not in tags and "OBJECT_STORAGE" not in tags:
                    continue
            cidr_str = cidr_entry.get("cidr", "")
            if cidr_str and ip_in_cidr(ip_str, cidr_str):
                try:
                    plen = ipaddress.ip_network(cidr_str, strict=False).prefixlen
                except Exception:
                    plen = 16
                if best_prefix is None or plen > best_prefix:
                    best_prefix = plen
    return best_prefix


def extract_host_from_input(raw_dest: str) -> str:
    """Extract clean IP, CIDR, or hostname/FQDN from user input (even if pasted as URL)."""
    s = (raw_dest or "").strip()
    if "://" in s:
        parsed = urlparse(s)
        if parsed.hostname:
            return parsed.hostname
    # Strip trailing path if any (but preserve CIDR slash like 10.0.0.0/24)
    if "/" in s:
        base, rest = s.split("/", 1)
        try:
            ipaddress.ip_network(s, strict=False)
            return s  # valid CIDR
        except Exception:
            s = base
    if ":" in s:
        # Check if IPv6 or host:port
        try:
            ipaddress.ip_address(s)
            return s
        except Exception:
            s = s.split(":", 1)[0]
    return s.strip()


def resolve_fqdn_live(hostname: str) -> Tuple[Optional[str], Optional[str]]:
    """Resolve an FQDN or hostname via live DNS to an IPv4 address."""
    try:
        infos = socket.getaddrinfo(hostname, None, socket.AF_INET, socket.SOCK_STREAM)
        if infos:
            return infos[0][4][0], None
    except Exception as e:
        return None, str(e)
    return None, "No IPv4 A-record returned by DNS"

def ip_in_cidr(ip_str: str, cidr_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
        network = ipaddress.ip_network(cidr_str, strict=False)
        return ip in network
    except Exception:
        return False

def port_in_range(port: int, port_spec: Optional[str]) -> bool:
    if not port_spec or port_spec in ["All", "ALL", "*"]:
        return True
    try:
        if "-" in str(port_spec):
            low, high = map(int, port_spec.split("-"))
            return low <= port <= high
        return int(port_spec) == port
    except Exception:
        return True

def protocol_matches(target_proto: str, rule_proto: Optional[str]) -> bool:
    if not rule_proto or rule_proto.upper() in ["ALL", "ALL PROTOCOLS", "6/17"]:
        return True
    target = target_proto.upper()
    rule = rule_proto.upper()
    if target == rule:
        return True
    if target == "TCP" and ("TCP" in rule or rule == "6"):
        return True
    if target == "UDP" and ("UDP" in rule or rule == "17"):
        return True
    if target == "ICMP" and ("ICMP" in rule or rule == "1"):
        return True
    return False

def trace_network_path(
    topology: Dict[str, Any],
    source_resource_id: str,
    destination: str,
    destination_type: str = "ip",  # "ip" or "instance"
    protocol: str = "TCP",
    port: int = 443
) -> Dict[str, Any]:
    if isinstance(topology, str):
        try:
            import json
            topology = json.loads(topology)
        except Exception:
            topology = {}

    hops: List[Dict[str, Any]] = []
    path_element_ids: List[str] = []
    is_fully_allowed = True
    blocked_stage: Optional[str] = None
    blocked_reason: Optional[str] = None

    # 1. Locate Source Instance and Subnet
    src_res = None
    src_subnet = None
    src_vcn = None
    src_comp = None

    for comp in topology.get("compartments", []):
        for vcn in comp.get("vcns", []):
            for sub in vcn.get("subnets", []):
                for res in sub.get("resources", []):
                    if res.get("id") == source_resource_id:
                        src_res = res
                        src_subnet = sub
                        src_vcn = vcn
                        src_comp = comp
                        break
                if src_res: break
            if src_res: break
        if src_res: break

    if not src_res:
        return {
            "allowed": False,
            "blocked_stage": "SOURCE_VALIDATION",
            "blocked_reason": f"Source compute instance '{source_resource_id}' was not found in scanned topology.",
            "hops": [],
            "path_elements": []
        }

    path_element_ids.append(f"res-{src_res['id']}")
    path_element_ids.append(f"subnet-{src_subnet['id']}")

    src_priv_ips = src_res.get("private_ips", [])
    src_pub_ips = src_res.get("public_ips", [])
    src_ip = src_priv_ips[0] if src_priv_ips else "0.0.0.0"
    vnic = src_res.get("primary_vnic", {})

    # Hop 1: Source Workload Verification
    res_state = src_res.get("state", "UNKNOWN")
    hop1_status = "ALLOWED" if res_state in ["RUNNING", "AVAILABLE"] else "WARNING"
    hop1_details = f"{src_res.get('name')} • IP: {src_ip}"
    if src_pub_ips:
        hop1_details += f" • Public: {src_pub_ips[0]}"
    if res_state != "RUNNING":
        hop1_details += f" • State: {res_state}"
    else:
        hop1_details += " • State: RUNNING"

    hops.append({
        "step": 1,
        "category": "WORKLOAD",
        "title": "Source Workload & VNIC",
        "status": hop1_status,
        "details": hop1_details,
        "entity_name": src_res.get("name"),
        "entity_id": src_res.get("id")
    })

    # Resolve Destination Target IP & Info (Supports IP, CIDR, Private Hostname, and Public/OSN FQDN)
    raw_dest = destination.strip()
    clean_input = extract_host_from_input(raw_dest)
    target_ip = clean_input
    resolved_fqdn = None
    target_res = None
    target_subnet = None
    target_vcn = None

    if destination_type == "instance":
        found = False
        for comp in topology.get("compartments", []):
            for vcn in comp.get("vcns", []):
                for sub in vcn.get("subnets", []):
                    for res in sub.get("resources", []):
                        if res.get("id") == destination:
                            target_res = res
                            target_subnet = sub
                            target_vcn = vcn
                            t_ips = res.get("private_ips", [])
                            if t_ips:
                                target_ip = t_ips[0]
                            found = True
                            break
                    if found: break
                if found: break
            if found: break
    else:
        # Check if clean_input is already an IP or CIDR; if not, treat as FQDN / Hostname
        is_ip_or_cidr = False
        try:
            ipaddress.ip_network(clean_input, strict=False)
            is_ip_or_cidr = True
        except Exception:
            is_ip_or_cidr = False

        if not is_ip_or_cidr and clean_input:
            resolved_fqdn = clean_input
            # 1. Check if hostname matches a scanned VM name in topology
            found_vm = False
            for comp in topology.get("compartments", []):
                for vcn in comp.get("vcns", []):
                    for sub in vcn.get("subnets", []):
                        for res in sub.get("resources", []):
                            vm_name = (res.get("name") or "").strip().lower()
                            if vm_name and (vm_name == clean_input.lower() or clean_input.lower().startswith(vm_name + ".")):
                                t_ips = res.get("private_ips", [])
                                if t_ips:
                                    target_res = res
                                    target_subnet = sub
                                    target_vcn = vcn
                                    target_ip = t_ips[0]
                                    found_vm = True
                                    break
                        if found_vm: break
                    if found_vm: break
                if found_vm: break

            # 2. If not a local VM name, perform live DNS resolution
            if not found_vm:
                dns_ip, dns_err = resolve_fqdn_live(clean_input)
                if not dns_ip:
                    return {
                        "allowed": False,
                        "blocked_stage": "DNS_RESOLUTION",
                        "blocked_reason": f"Could not resolve FQDN '{clean_input}' via live DNS ({dns_err}).",
                        "hops": hops + [{
                            "step": 2,
                            "category": "DNS",
                            "title": "DNS Resolution",
                            "status": "BLOCKED",
                            "details": f"Failed to resolve '{clean_input}': {dns_err}",
                            "entity_name": clean_input
                        }],
                        "path_elements": path_element_ids
                    }
                target_ip = dns_ip

        # Check if resolved IP matches an internal VM in our topology
        clean_target = target_ip.split('/')[0].split(':')[0].strip() if target_ip else ""
        found = False
        if not target_res:
            for comp in topology.get("compartments", []):
                for vcn in comp.get("vcns", []):
                    for sub in vcn.get("subnets", []):
                        for res in sub.get("resources", []):
                            priv_ips = [ip.split('/')[0].split(':')[0].strip() for ip in res.get("private_ips", [])]
                            pub_ips = [ip.split('/')[0].split(':')[0].strip() for ip in res.get("public_ips", [])]
                            if clean_target and (clean_target in priv_ips or clean_target in pub_ips):
                                target_res = res
                                target_subnet = sub
                                target_vcn = vcn
                                found = True
                                break
                        if found: break
                    if found: break
                if found: break

    # Hop 2: Attached Network Security Groups (NSGs) Egress
    nsgs = vnic.get("nsgs", [])
    nsg_allowed = False
    nsg_rule_matched = None

    if not nsgs:
        # If no NSG is directly attached, traffic passes to Subnet Security Lists
        hops.append({
            "step": 2,
            "category": "NSG",
            "title": "Network Security Groups (NSGs)",
            "status": "ALLOWED",
            "details": "No NSGs attached (Subnet Security Lists govern traffic)",
            "entity_name": "No Attached NSG"
        })
    else:
        for n in nsgs:
            for r in n.get("rules", []):
                if r.get("direction", "").upper() == "EGRESS":
                    if protocol_matches(protocol, r.get("protocol")):
                        if port_in_range(port, r.get("ports")):
                            rule_cidr = r.get("cidr", "")
                            if rule_cidr == "0.0.0.0/0" or ip_in_cidr(target_ip, rule_cidr):
                                nsg_allowed = True
                                nsg_rule_matched = f"{n.get('display_name')} (Egress {r.get('protocol')} to {rule_cidr})"
                                break
            if nsg_allowed:
                break

        if nsg_allowed:
            hops.append({
                "step": 2,
                "category": "NSG",
                "title": "Network Security Groups (NSGs)",
                "status": "ALLOWED",
                "details": f"Permitted: {nsg_rule_matched}",
                "entity_name": "NSG Egress Rule"
            })
        else:
            is_fully_allowed = False
            blocked_stage = "NSG_EGRESS"
            blocked_reason = f"No attached NSG permits outbound {protocol} on port {port} to {target_ip}"
            hops.append({
                "step": 2,
                "category": "NSG",
                "title": "Network Security Groups (NSGs)",
                "status": "BLOCKED",
                "details": f"Blocked: No NSG rule permits {protocol}:{port} to {target_ip}",
                "entity_name": "NSG Egress Filter"
            })

    # Hop 3: Subnet Security Lists (SLs) Egress
    if is_fully_allowed:
        sec_lists = src_subnet.get("security_lists", [])
        sl_allowed = False
        sl_rule_matched = None

        if not sec_lists:
            # If no security lists, allow by default
            sl_allowed = True
            sl_rule_matched = "Default Subnet Egress"
        else:
            for sl in sec_lists:
                for r in sl.get("egress_rules", []):
                    if protocol_matches(protocol, r.get("protocol")):
                        if port_in_range(port, r.get("ports")):
                            rule_cidr = r.get("cidr", "")
                            if rule_cidr == "0.0.0.0/0" or ip_in_cidr(target_ip, rule_cidr):
                                sl_allowed = True
                                sl_rule_matched = f"{sl.get('display_name')} ({r.get('protocol')} to {rule_cidr})"
                                break
                if sl_allowed:
                    break

        if sl_allowed:
            hops.append({
                "step": 3,
                "category": "SECURITY_LIST",
                "title": "Subnet Security List (Egress)",
                "status": "ALLOWED",
                "details": f"Permitted: {sl_rule_matched}",
                "entity_name": "Security List Egress Rule"
            })
        else:
            is_fully_allowed = False
            blocked_stage = "SECURITY_LIST_EGRESS"
            blocked_reason = f"No egress rule permits outbound {protocol} on port {port} to {target_ip}"
            hops.append({
                "step": 3,
                "category": "SECURITY_LIST",
                "title": "Subnet Security List (Egress)",
                "status": "BLOCKED",
                "details": f"Blocked: Subnet Security List drops {protocol}:{port} to {target_ip}",
                "entity_name": "Security List Filter"
            })

    # Hop 4: Subnet Route Table Next-Hop Evaluation
    matching_route_rule = None
    target_gw = None
    target_gw_id = None
    drg_hub_id = None
    dest_gw = None

    if is_fully_allowed:
        route_table = src_subnet.get("route_table") or {}
        route_rules = route_table.get("rules", [])
        
        # Check if local to same subnet CIDR
        if ip_in_cidr(target_ip, src_subnet.get("cidr_block", "")):
            matching_route_rule = {
                "destination": src_subnet.get("cidr_block"),
                "target_type": "LOCAL",
                "description": "Local Subnet Traffic (Intra-Subnet)"
            }
        # Check if local to VCN CIDR
        elif ip_in_cidr(target_ip, src_vcn.get("cidr_block", "")):
            matching_route_rule = {
                "destination": src_vcn.get("cidr_block"),
                "target_type": "LOCAL_VCN",
                "description": f"Local VCN Traffic within {src_vcn.get('display_name')}"
            }
        else:
            # Longest prefix match against route table rules (including live OCI SERVICE_CIDR_BLOCK)
            tenancy_region = (topology.get("tenancy") or {}).get("region", "")
            best_prefix_len = -1
            for r in route_rules:
                dest_cidr = r.get("destination", "")
                dest_type = r.get("destination_type", "")
                if dest_type == "SERVICE_CIDR_BLOCK" or (dest_cidr and (dest_cidr.startswith("all-") or dest_cidr.startswith("oci-"))):
                    svc_prefix = match_oci_service_cidr(target_ip, dest_cidr, tenancy_region)
                    if svc_prefix is not None and svc_prefix > best_prefix_len:
                        best_prefix_len = svc_prefix
                        matching_route_rule = r
                elif dest_cidr and ip_in_cidr(target_ip, dest_cidr):
                    try:
                        prefix_len = ipaddress.ip_network(dest_cidr, strict=False).prefixlen
                    except Exception:
                        prefix_len = 0
                    if prefix_len > best_prefix_len:
                        best_prefix_len = prefix_len
                        matching_route_rule = r

        if matching_route_rule:
            target_gw_id = matching_route_rule.get("network_entity_id")
            # Find Gateway or DRG Attachment object
            if target_gw_id:
                for gw in src_vcn.get("gateways", []):
                    if gw.get("id") == target_gw_id or gw.get("drg_id") == target_gw_id:
                        target_gw = gw
                        path_element_ids.append(f"gw-{gw['id']}")
                        # Only add DRG hub if gateway is actually a DRG or DRG Attachment!
                        if gw.get("gateway_type") in ["drgs", "drg_attachments"] and gw.get("drg_id"):
                            path_element_ids.append(f"drg-hub-{gw.get('drg_id')}")
                        break

            # If not found directly on VCN gateways, search compartment DRGs
            if not target_gw and target_gw_id:
                for comp in topology.get("compartments", []):
                    for d in comp.get("drgs", []):
                        if d.get("id") == target_gw_id or any(att.get("id") == target_gw_id for att in d.get("attachments", [])):
                            target_gw = {
                                "id": d["id"],
                                "display_name": f"DRG: {d.get('display_name')}",
                                "gateway_type": "drgs",
                                "drg_id": d["id"],
                                "route_tables": d.get("route_tables", [])
                            }
                            path_element_ids.append(f"drg-hub-{d['id']}")
                            break

            # DRG hub ID is strictly set ONLY if target gateway is a DRG or DRG Attachment!
            # Never set drg_hub_id for Internet Gateways, NAT Gateways, or Service Gateways!
            dest_gw = None
            drg_hub_id = None
            if target_gw and target_gw.get("gateway_type") in ["drgs", "drg_attachments"]:
                drg_hub_id = target_gw.get("drg_id") or target_gw.get("id")

            if target_vcn and src_vcn and target_vcn.get("id") != src_vcn.get("id") and drg_hub_id:
                for gw in target_vcn.get("gateways", []):
                    if gw.get("gateway_type") in ["drgs", "drg_attachments"]:
                        if gw.get("drg_id") == drg_hub_id or not gw.get("drg_id"):
                            dest_gw = gw
                            path_element_ids.append(f"gw-{gw['id']}")
                            break

            target_label = target_gw.get("display_name") if target_gw else matching_route_rule.get("target_type", "Gateway")
            hops.append({
                "step": 4,
                "category": "ROUTE_TABLE",
                "title": f"Route Table: {route_table.get('display_name', 'Default Route Table')}",
                "status": "ALLOWED",
                "details": f"Matched '{matching_route_rule.get('destination')}' &rarr; Next-Hop: {target_label}",
                "entity_name": target_label,
                "entity_id": target_gw_id
            })
        else:
            is_fully_allowed = False
            blocked_stage = "ROUTE_TABLE"
            rt_display = route_table.get('display_name', 'Default Route Table')
            blocked_reason = f"No route rule in '{rt_display}' matches destination IP {target_ip}."
            rt_id = src_subnet.get("route_table_id") or "default"
            path_element_ids.append(f"rt-{rt_id}")
            hops.append({
                "step": 4,
                "category": "ROUTE_TABLE",
                "title": f"Route Table: {rt_display}",
                "status": "BLOCKED",
                "details": f"Blocked: No route to {target_ip}",
                "entity_name": "Route Table Dropped"
            })

    # Hop 5: Gateway / Attachment Constraints
    if is_fully_allowed and matching_route_rule:
        gw_type = target_gw.get("gateway_type") if target_gw else matching_route_rule.get("target_type", "")
        
        if gw_type == "internet_gateways":
            # Check if destination is private RFC1918 IP
            is_dest_private = False
            try:
                is_dest_private = ipaddress.ip_address(target_ip).is_private
            except Exception:
                pass

            if is_dest_private:
                is_fully_allowed = False
                blocked_stage = "GATEWAY_CONSTRAINT"
                blocked_reason = f"Internet Gateway cannot route to private RFC1918 IP {target_ip} (Requires DRG or LPG)"
                hops.append({
                    "step": 5,
                    "category": "GATEWAY",
                    "title": "Internet Gateway",
                    "status": "BLOCKED",
                    "details": f"Blocked: Cannot route private IP {target_ip} through Internet Gateway",
                    "entity_name": "IGW Cannot Route Private IP"
                })
            elif src_pub_ips:
                hops.append({
                    "step": 5,
                    "category": "GATEWAY",
                    "title": "Internet Gateway Egress",
                    "status": "ALLOWED",
                    "details": f"Forwarded via Internet Gateway to Public Internet (Source Public IP: {src_pub_ips[0]})",
                    "entity_name": target_gw.get("display_name", "Internet Gateway") if target_gw else "Internet Gateway"
                })
            else:
                is_fully_allowed = False
                blocked_stage = "GATEWAY_CONSTRAINT"
                blocked_reason = f"Subnet routes to Internet Gateway, but source VM has no Public/Floating IP"
                hops.append({
                    "step": 5,
                    "category": "GATEWAY",
                    "title": "Internet Gateway",
                    "status": "BLOCKED",
                    "details": "Blocked: Source VM missing Public IP (packets dropped by IGW)",
                    "entity_name": "IGW Missing Public IP"
                })
        elif gw_type == "nat_gateways":
            hops.append({
                "step": 5,
                "category": "GATEWAY",
                "title": "NAT Gateway",
                "status": "ALLOWED",
                "details": f"Outbound NAT egress permitted (NAT IP: {target_gw.get('nat_ip', 'Dynamic')})",
                "entity_name": target_gw.get("display_name", "NAT Gateway") if target_gw else "NAT Gateway"
            })
        elif gw_type == "service_gateways":
            hops.append({
                "step": 5,
                "category": "GATEWAY",
                "title": "Service Gateway (Oracle Services Network)",
                "status": "ALLOWED",
                "details": f"Private OCI backbone routing to Oracle Services Network via {target_gw.get('display_name', 'Service Gateway')} ({matching_route_rule.get('destination')})",
                "entity_name": target_gw.get("display_name", "Service Gateway") if target_gw else "Service Gateway"
            })
        elif gw_type in ["drgs", "drg_attachments"]:
            hops.append({
                "step": 5,
                "category": "DRG_TRANSIT",
                "title": f"DRG Transit: {target_gw.get('display_name', 'DRG')}",
                "status": "ALLOWED",
                "details": f"Forwarded through Central DRG Hub to destination attachment",
                "entity_name": "DRG Transit Router"
            })
        elif gw_type == "local_peering_gateways":
            hops.append({
                "step": 5,
                "category": "GATEWAY",
                "title": "Local Peering Gateway (LPG)",
                "status": "ALLOWED",
                "details": f"Packet forwarded across private peering link: {target_gw.get('display_name', 'LPG')}.",
                "entity_name": "LPG Peering Link"
            })
        elif "LOCAL" in str(gw_type).upper():
            hops.append({
                "step": 5,
                "category": "GATEWAY",
                "title": "Local VCN Routing",
                "status": "ALLOWED",
                "details": "Direct internal delivery within local VCN / Subnet boundary.",
                "entity_name": "Direct VCN Forwarding"
            })
        else:
            hops.append({
                "step": 5,
                "category": "GATEWAY",
                "title": "Gateway Forwarding",
                "status": "ALLOWED",
                "details": f"Forwarded to {target_label}",
                "entity_name": target_label
            })

    # Hop 6: Destination Ingress Security (if internal target)
    if is_fully_allowed and target_res:
        path_element_ids.append(f"subnet-{target_subnet['id']}")
        path_element_ids.append(f"res-{target_res['id']}")

        dest_sls = target_subnet.get("security_lists", [])
        dest_ingress_allowed = False
        dest_rule_matched = None

        if not dest_sls:
            dest_ingress_allowed = True
            dest_rule_matched = "Default Permitted"
        else:
            for sl in dest_sls:
                for r in sl.get("ingress_rules", []):
                    if protocol_matches(protocol, r.get("protocol")):
                        if port_in_range(port, r.get("ports")):
                            rule_cidr = r.get("cidr", "")
                            if rule_cidr == "0.0.0.0/0" or ip_in_cidr(src_ip, rule_cidr):
                                dest_ingress_allowed = True
                                dest_rule_matched = f"{sl.get('display_name')} (Ingress: {r.get('protocol')} [ports: {r.get('ports')}] from {rule_cidr})"
                                break
                if dest_ingress_allowed:
                    break

        if dest_ingress_allowed:
            hops.append({
                "step": 6,
                "category": "DESTINATION_SECURITY",
                "title": "Subnet Security List (Ingress)",
                "status": "ALLOWED",
                "details": f"Permitted: Inbound {protocol}:{port} allowed by {dest_rule_matched}",
                "entity_name": "Destination Ingress Rule"
            })
        else:
            is_fully_allowed = False
            blocked_stage = "DESTINATION_INGRESS"
            blocked_reason = f"Target Subnet '{target_subnet.get('display_name')}' Security Lists drop inbound {protocol} traffic on port {port}"
            hops.append({
                "step": 6,
                "category": "DESTINATION_SECURITY",
                "title": "Subnet Security List (Ingress)",
                "status": "BLOCKED",
                "details": f"Blocked: Inbound {protocol}:{port} dropped by destination Security List",
                "entity_name": "Destination Ingress Dropped"
            })

    dest_state = target_res.get("state") if target_res else None
    dest_gw_id = dest_gw.get("id") if ('dest_gw' in locals() and dest_gw) else None
    drg_hub_id = drg_hub_id if 'drg_hub_id' in locals() else None

    # Determine exact blocked element id for visualization
    blocked_element_id = None
    if not is_fully_allowed:
        if blocked_stage in ["NSG_EGRESS"]:
            blocked_element_id = f"res-{src_res['id']}"
        elif blocked_stage in ["ROUTE_TABLE"]:
            rt_id = src_subnet.get("route_table_id") or "default"
            blocked_element_id = f"rt-{rt_id}"
        elif blocked_stage in ["SECURITY_LIST_EGRESS"]:
            blocked_element_id = f"subnet-{src_subnet['id']}"
        elif blocked_stage in ["GATEWAY_CONSTRAINT"]:
            blocked_element_id = f"gw-{target_gw['id']}" if target_gw else f"subnet-{src_subnet['id']}"
        elif blocked_stage in ["DESTINATION_INGRESS"]:
            blocked_element_id = f"subnet-{target_subnet['id']}" if target_subnet else None

    # Check if destination VM is inactive/unresponsive
    if is_fully_allowed and target_res:
        target_state = target_res.get("state", "RUNNING")
        if target_state != "RUNNING":
            hops.append({
                "step": len(hops) + 1,
                "category": "VNIC_STATUS",
                "title": f"Destination VNIC — VM Inactive ({target_state})",
                "status": "WARNING",
                "details": f"Packets reached destination VNIC, but instance '{target_res.get('name')}' is {target_state}",
                "entity_name": "Destination VNIC / Inactive VM"
            })

    return {
        "allowed": is_fully_allowed,
        "blocked_stage": blocked_stage,
        "blocked_reason": blocked_reason,
        "blocked_element_id": blocked_element_id,
        "source": {
            "id": src_res.get("id"),
            "name": src_res.get("name"),
            "ip": src_ip,
            "public_ip": src_pub_ips[0] if src_pub_ips else None,
            "subnet": src_subnet.get("display_name"),
            "subnet_id": src_subnet.get("id"),
            "vcn": src_vcn.get("display_name"),
            "vcn_id": src_vcn.get("id"),
            "gateway_id": target_gw.get("id") if target_gw else None,
            "gateway_type": target_gw.get("gateway_type") if target_gw else None,
            "gateway_name": target_gw.get("display_name") if target_gw else None
        },
        "drg_id": drg_hub_id,
        "destination_gateway_id": dest_gw_id,
        "destination": {
            "type": destination_type,
            "id": target_res.get("id") if target_res else None,
            "resource_id": target_res.get("id") if target_res else None,
            "name": target_res.get("name") if target_res else None,
            "resource_name": target_res.get("name") if target_res else None,
            "ip": target_ip,
            "fqdn": resolved_fqdn,
            "subnet": target_subnet.get("display_name") if target_subnet else None,
            "subnet_id": target_subnet.get("id") if target_subnet else None,
            "vcn": target_vcn.get("display_name") if target_vcn else None,
            "vcn_id": target_vcn.get("id") if target_vcn else None,
            "state": dest_state,
            "is_unresponsive": (dest_state is not None and dest_state != "RUNNING")
        },
        "protocol": protocol,
        "port": port,
        "hops": hops,
        "path_elements": path_element_ids
    }
