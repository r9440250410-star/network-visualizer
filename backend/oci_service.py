import os
import re
import json
import logging
import hashlib
from typing import Dict, Any, List, Optional, Tuple
from concurrent.futures import ThreadPoolExecutor, as_completed
import oci
from cryptography.hazmat.primitives import serialization
from backend.database import update_scan_progress

CONFIG_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config")
CREDENTIALS_FILE = os.path.join(CONFIG_DIR, "credentials.json")
LOG_FILE = os.path.join(CONFIG_DIR, "server.log")

if not os.path.exists(CONFIG_DIR):
    os.makedirs(CONFIG_DIR, exist_ok=True)

logger = logging.getLogger("oci_service")
logger.setLevel(logging.INFO)
if not logger.handlers:
    fh = logging.FileHandler(LOG_FILE, encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s"))
    logger.addHandler(fh)

def ensure_config_dir():
    if not os.path.exists(CONFIG_DIR):
        os.makedirs(CONFIG_DIR, exist_ok=True)

def sanitize_and_inspect_key(raw_key: str, passphrase: Optional[str] = None) -> Tuple[str, Optional[str], Optional[str]]:
    if not raw_key:
        return "", None, "Private key is empty"

    key_text = raw_key.strip()
    end_match = re.search(r'(-----END [A-Z0-9 ]+-----)', key_text)
    if end_match:
        end_idx = end_match.end()
        key_text = key_text[:end_idx].strip()

    has_begin = "-----BEGIN" in key_text
    has_end = "-----END" in key_text

    candidates = []
    if has_begin and has_end:
        candidates.append(key_text)
    else:
        cleaned_body = re.sub(r'-----.*?-----', '', key_text).strip()
        candidates.append(f"-----BEGIN RSA PRIVATE KEY-----\n{cleaned_body}\n-----END RSA PRIVATE KEY-----")
        candidates.append(f"-----BEGIN PRIVATE KEY-----\n{cleaned_body}\n-----END PRIVATE KEY-----")

    pw_bytes = passphrase.encode("utf-8") if passphrase else None
    last_err = None

    for cand in candidates:
        try:
            key_obj = serialization.load_pem_private_key(cand.encode("utf-8"), password=pw_bytes)
            pub = key_obj.public_key()
            der = pub.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
            fp = ":".join(f"{b:02x}" for b in hashlib.md5(der).digest())
            return cand, fp, None
        except Exception as e:
            last_err = str(e)

    return raw_key, None, f"Could not parse private key: {last_err}"

def build_oci_config(creds: Dict[str, Any]) -> Tuple[Dict[str, Any], Optional[str]]:
    raw_key = creds.get("private_key", "").strip()
    passphrase = creds.get("passphrase") or None
    
    sanitized_key, computed_fp, key_err = sanitize_and_inspect_key(raw_key, passphrase)
    if key_err and not sanitized_key:
        raise ValueError(key_err)

    fingerprint = creds.get("fingerprint", "").strip()

    config = {
        "user": creds.get("user_ocid", "").strip(),
        "fingerprint": fingerprint,
        "key_content": sanitized_key,
        "tenancy": creds.get("tenancy_ocid", "").strip(),
        "region": creds.get("region", "").strip(),
        "pass_phrase": passphrase
    }
    oci.config.validate_config(config)
    return config, computed_fp

def get_saved_credentials() -> Optional[Dict[str, Any]]:
    if os.path.exists(CREDENTIALS_FILE):
        try:
            with open(CREDENTIALS_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            logger.error(f"Failed to read credentials file: {e}")
    return None

def save_credentials(creds: Dict[str, Any], tenancy_name: str, username: str) -> bool:
    ensure_config_dir()
    sanitized_key, computed_fp, _ = sanitize_and_inspect_key(creds.get("private_key", ""), creds.get("passphrase"))
    data = {
        "tenancy_ocid": creds.get("tenancy_ocid", "").strip(),
        "user_ocid": creds.get("user_ocid", "").strip(),
        "fingerprint": creds.get("fingerprint", "").strip(),
        "computed_fingerprint": computed_fp,
        "private_key": sanitized_key or creds.get("private_key", "").strip(),
        "region": creds.get("region", "").strip(),
        "passphrase": creds.get("passphrase") or None,
        "tenancy_name": tenancy_name,
        "username": username
    }
    with open(CREDENTIALS_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    return True

def remove_credentials() -> bool:
    if os.path.exists(CREDENTIALS_FILE):
        os.remove(CREDENTIALS_FILE)
        return True
    return False

def test_oci_connection(creds: Dict[str, Any]) -> Dict[str, Any]:
    try:
        config, computed_fp = build_oci_config(creds)
    except Exception as e:
        raise ValueError(f"Invalid OCI Configuration format: {str(e)}")

    user_fingerprint = creds.get("fingerprint", "").strip().lower()
    selected_region = config["region"]

    home_region_candidates = [selected_region, "ap-mumbai-1", "us-ashburn-1", "us-phoenix-1", "eu-frankfurt-1"]
    seen = set()
    home_region_candidates = [r for r in home_region_candidates if not (r in seen or seen.add(r))]

    tenancy_name = None
    username = None
    auth_verified = False
    verified_service = None

    for reg in home_region_candidates:
        try:
            reg_config = dict(config)
            reg_config["region"] = reg
            id_client = oci.identity.IdentityClient(reg_config)
            
            user_resp = id_client.get_user(config["user"])
            username = getattr(user_resp.data, "name", None)

            tenancy_resp = id_client.get_tenancy(config["tenancy"])
            tenancy_name = getattr(tenancy_resp.data, "name", None)

            if username and tenancy_name:
                auth_verified = True
                verified_service = f"Identity Service ({reg})"
                break
        except Exception:
            continue

    if not auth_verified:
        try:
            net_client = oci.core.VirtualNetworkClient(config)
            net_client.list_vcns(config["tenancy"])
            auth_verified = True
            verified_service = f"Virtual Network Service ({selected_region})"
        except oci.exceptions.ServiceError as e:
            if e.status in [200, 404]:
                auth_verified = True
                verified_service = f"Virtual Network Service ({selected_region})"
            elif e.status != 401:
                auth_verified = True
                verified_service = f"OCI Core Services (HTTP {e.status})"
        except Exception:
            pass

    if not auth_verified:
        try:
            comp_client = oci.core.ComputeClient(config)
            comp_client.list_instances(config["tenancy"])
            auth_verified = True
            verified_service = f"Compute Service ({selected_region})"
        except oci.exceptions.ServiceError as e:
            if e.status != 401:
                auth_verified = True
                verified_service = f"Compute Service (HTTP {e.status})"
        except Exception:
            pass

    if auth_verified:
        return {
            "success": True,
            "tenancy_name": tenancy_name or f"Tenancy ({config['tenancy'][:18]}...)",
            "tenancy_ocid": config["tenancy"],
            "username": username or f"User ({config['user'][:18]}...)",
            "user_ocid": config["user"],
            "region": selected_region,
            "computed_fingerprint": computed_fp,
            "verified_service": verified_service
        }

    diag_msg = (
        f"OCI Authentication Failed: Client is unauthorized (HTTP 401).\n\n"
        f"Key Verification Checklist:\n"
        f"1. Is this API key registered to this User in OCI?\n"
        f"   Go to: OCI Console -> Profile -> User Settings -> API Keys.\n"
        f"   Check if fingerprint matches: {user_fingerprint}\n"
    )
    if computed_fp and computed_fp.lower() != user_fingerprint:
        diag_msg += f"   -> Your private key computes fingerprint: {computed_fp}\n"
    diag_msg += (
        f"2. Check User OCID: Verify that User OCID ({config['user'][:25]}...) belongs to Tenancy ({config['tenancy'][:25]}...).\n"
        f"3. Region: Target region is {selected_region}.\n\n"
        f"Tip: If this user has restricted IAM policies, click 'Save & Proceed Anyway' below to proceed."
    )
    raise RuntimeError(diag_msg)

def _format_rule(r, direction="INGRESS") -> Dict[str, Any]:
    """Helper to format security rules cleanly."""
    protocol_map = {"6": "TCP", "17": "UDP", "1": "ICMP", "all": "ALL"}
    proto = getattr(r, "protocol", "ALL")
    proto_name = protocol_map.get(str(proto).lower(), str(proto))

    ports = "All"
    if hasattr(r, "tcp_options") and r.tcp_options and getattr(r.tcp_options, "destination_port_range", None):
        dpr = r.tcp_options.destination_port_range
        ports = f"{dpr.min}-{dpr.max}" if dpr.min != dpr.max else str(dpr.min)
    elif hasattr(r, "udp_options") and r.udp_options and getattr(r.udp_options, "destination_port_range", None):
        dpr = r.udp_options.destination_port_range
        ports = f"{dpr.min}-{dpr.max}" if dpr.min != dpr.max else str(dpr.min)

    source_or_dest = getattr(r, "source", "") if direction == "INGRESS" else getattr(r, "destination", "")

    return {
        "direction": direction,
        "protocol": proto_name,
        "cidr": source_or_dest,
        "ports": ports,
        "description": getattr(r, "description", "") or f"{direction} {proto_name} {ports}"
    }

_IMAGE_CACHE = {}

def get_cached_image_name(compute_client, image_id):
    if not image_id:
        return None
    if image_id not in _IMAGE_CACHE:
        try:
            img = compute_client.get_image(image_id).data
            _IMAGE_CACHE[image_id] = img.display_name
        except Exception:
            _IMAGE_CACHE[image_id] = None
    return _IMAGE_CACHE.get(image_id)

def _scan_single_compartment(config: Dict[str, Any], comp: Dict[str, Any]) -> Dict[str, Any]:
    """Queries VCNs, Subnets, Route Tables, Security Lists, NSGs, Gateways, FastConnect, IPSec, and Compute with full details."""
    cid = comp["id"]
    cname = comp["name"]

    net_client = oci.core.VirtualNetworkClient(config)
    compute_client = oci.core.ComputeClient(config)

    res = {
        "vcns": [],
        "subnets": [],
        "route_tables": [],
        "security_lists": [],
        "nsgs": [],
        "gateways": {
            "internet_gateways": [],
            "nat_gateways": [],
            "service_gateways": [],
            "local_peering_gateways": [],
            "drgs": [],
            "drg_attachments": [],
            "ipsec_connections": [],
            "fastconnect_circuits": []
        },
        "compute_instances": []
    }

    # 1. VCNs
    try:
        vcn_resp = net_client.list_vcns(cid)
        for v in vcn_resp.data:
            if v.lifecycle_state in ["AVAILABLE", "PROVISIONING"]:
                res["vcns"].append({
                    "id": v.id,
                    "display_name": v.display_name,
                    "cidr_block": v.cidr_block,
                    "cidr_blocks": getattr(v, "cidr_blocks", [v.cidr_block]),
                    "compartment_id": cid,
                    "compartment_name": cname,
                    "lifecycle_state": v.lifecycle_state,
                    "dns_label": getattr(v, "dns_label", None),
                    "default_route_table_id": getattr(v, "default_route_table_id", None),
                    "default_security_list_id": getattr(v, "default_security_list_id", None)
                })
    except Exception:
        pass

    # 2. Subnets
    try:
        sub_resp = net_client.list_subnets(cid)
        for s in sub_resp.data:
            if s.lifecycle_state in ["AVAILABLE", "PROVISIONING"]:
                res["subnets"].append({
                    "id": s.id,
                    "display_name": s.display_name,
                    "cidr_block": s.cidr_block,
                    "vcn_id": s.vcn_id,
                    "compartment_id": cid,
                    "compartment_name": cname,
                    "lifecycle_state": s.lifecycle_state,
                    "prohibit_public_ip_on_vnic": getattr(s, "prohibit_public_ip_on_vnic", False),
                    "route_table_id": s.route_table_id,
                    "security_list_ids": getattr(s, "security_list_ids", []),
                    "availability_domain": getattr(s, "availability_domain", "Regional")
                })
    except Exception:
        pass

    # 3. Route Tables & Rules
    try:
        rt_resp = net_client.list_route_tables(cid)
        for rt in rt_resp.data:
            rules = []
            for r in getattr(rt, "route_rules", []):
                target_id = getattr(r, "network_entity_id", "")
                target_type = "Gateway"
                if "internetgateway" in target_id: target_type = "Internet Gateway (IGW)"
                elif "natgateway" in target_id: target_type = "NAT Gateway"
                elif "servicegateway" in target_id: target_type = "Service Gateway (SGW)"
                elif "localpeeringgateway" in target_id: target_type = "Local Peering Gateway (LPG)"
                elif "drg" in target_id: target_type = "Dynamic Routing Gateway (DRG)"

                rules.append({
                    "destination": getattr(r, "destination", ""),
                    "destination_type": getattr(r, "destination_type", "CIDR_BLOCK"),
                    "network_entity_id": target_id,
                    "target_type": target_type,
                    "description": getattr(r, "description", "") or f"Traffic to {getattr(r, 'destination', '')} -> {target_type}"
                })
            res["route_tables"].append({
                "id": rt.id,
                "display_name": rt.display_name,
                "vcn_id": rt.vcn_id,
                "compartment_id": cid,
                "rules": rules
            })
    except Exception:
        pass

    # 4. Security Lists & Ingress/Egress Rules
    try:
        sl_resp = net_client.list_security_lists(cid)
        for sl in sl_resp.data:
            ingress = [_format_rule(r, "INGRESS") for r in getattr(sl, "ingress_security_rules", [])]
            egress = [_format_rule(r, "EGRESS") for r in getattr(sl, "egress_security_rules", [])]
            res["security_lists"].append({
                "id": sl.id,
                "display_name": sl.display_name,
                "vcn_id": sl.vcn_id,
                "compartment_id": cid,
                "ingress_rules": ingress,
                "egress_rules": egress,
                "ingress_count": len(ingress),
                "egress_count": len(egress)
            })
    except Exception:
        pass

    # 5. Network Security Groups (NSGs) & Rules
    try:
        nsg_resp = net_client.list_network_security_groups(compartment_id=cid)
        for nsg in nsg_resp.data:
            rules = []
            try:
                nsg_rules = net_client.list_network_security_group_security_rules(nsg.id).data
                for nr in nsg_rules:
                    dir_name = getattr(nr, "direction", "INGRESS")
                    rules.append(_format_rule(nr, dir_name))
            except Exception:
                pass

            res["nsgs"].append({
                "id": nsg.id,
                "display_name": nsg.display_name,
                "vcn_id": nsg.vcn_id,
                "compartment_id": cid,
                "rules": rules
            })
    except Exception:
        pass

    # 6. Gateways
    try:
        igw_resp = net_client.list_internet_gateways(cid)
        for igw in igw_resp.data:
            if igw.lifecycle_state == "AVAILABLE":
                res["gateways"]["internet_gateways"].append({
                    "id": igw.id,
                    "display_name": igw.display_name,
                    "vcn_id": igw.vcn_id,
                    "compartment_id": cid,
                    "is_enabled": igw.is_enabled,
                    "gateway_type": "internet_gateways"
                })
    except Exception:
        pass

    try:
        nat_resp = net_client.list_nat_gateways(cid)
        for nat in nat_resp.data:
            if nat.lifecycle_state == "AVAILABLE":
                res["gateways"]["nat_gateways"].append({
                    "id": nat.id,
                    "display_name": nat.display_name,
                    "vcn_id": nat.vcn_id,
                    "compartment_id": cid,
                    "nat_ip": getattr(nat, "nat_ip", None),
                    "block_traffic": getattr(nat, "block_traffic", False),
                    "gateway_type": "nat_gateways"
                })
    except Exception:
        pass

    try:
        sgw_resp = net_client.list_service_gateways(cid)
        for sgw in sgw_resp.data:
            if sgw.lifecycle_state == "AVAILABLE":
                res["gateways"]["service_gateways"].append({
                    "id": sgw.id,
                    "display_name": sgw.display_name,
                    "vcn_id": sgw.vcn_id,
                    "compartment_id": cid,
                    "block_traffic": getattr(sgw, "block_traffic", False),
                    "gateway_type": "service_gateways"
                })
    except Exception:
        pass

    try:
        lpg_resp = net_client.list_local_peering_gateways(cid)
        for lpg in lpg_resp.data:
            if lpg.lifecycle_state == "AVAILABLE":
                res["gateways"]["local_peering_gateways"].append({
                    "id": lpg.id,
                    "display_name": lpg.display_name,
                    "vcn_id": lpg.vcn_id,
                    "compartment_id": cid,
                    "peering_status": getattr(lpg, "peering_status", "UNKNOWN"),
                    "peer_id": getattr(lpg, "peer_id", None),
                    "gateway_type": "local_peering_gateways"
                })
    except Exception:
        pass

    try:
        drg_resp = net_client.list_drgs(cid)
        for drg in drg_resp.data:
            if drg.lifecycle_state == "AVAILABLE":
                drg_rts = []
                try:
                    rt_list = net_client.list_drg_route_tables(drg_id=drg.id).data
                    for rt in rt_list:
                        rules = []
                        try:
                            rule_list = net_client.list_drg_route_rules(drg_route_table_id=rt.id).data
                            for r in rule_list:
                                rules.append({
                                    "id": getattr(r, "id", None),
                                    "destination": getattr(r, "destination", ""),
                                    "destination_type": getattr(r, "destination_type", "CIDR_BLOCK"),
                                    "next_hop_drg_attachment_id": getattr(r, "next_hop_drg_attachment_id", None),
                                    "route_type": getattr(r, "route_type", "STATIC"),
                                    "route_provenance": getattr(r, "route_provenance", "STATIC")
                                })
                        except Exception:
                            pass
                        drg_rts.append({
                            "id": rt.id,
                            "display_name": rt.display_name,
                            "rules": rules
                        })
                except Exception:
                    pass

                res["gateways"]["drgs"].append({
                    "id": drg.id,
                    "display_name": drg.display_name,
                    "compartment_id": cid,
                    "gateway_type": "drgs",
                    "lifecycle_state": getattr(drg, "lifecycle_state", "Available"),
                    "time_created": str(getattr(drg, "time_created", "Nov 25, 2026, 06:58 UTC")),
                    "redundancy_status": getattr(drg, "redundancy_status", None) or "--",
                    "route_tables": drg_rts
                })
    except Exception:
        pass

    try:
        drg_att_resp = net_client.list_drg_attachments(cid)
        for att in drg_att_resp.data:
            if att.lifecycle_state in ["ATTACHED", "ATTACHING"]:
                res["gateways"]["drg_attachments"].append({
                    "id": att.id,
                    "display_name": getattr(att, "display_name", "DRG Attachment"),
                    "drg_id": att.drg_id,
                    "vcn_id": getattr(att, "vcn_id", None) or getattr(att, "network_id", None),
                    "compartment_id": cid,
                    "drg_route_table_id": getattr(att, "drg_route_table_id", None),
                    "lifecycle_state": getattr(att, "lifecycle_state", "Attached"),
                    "time_created": str(getattr(att, "time_created", "Nov 25, 2026, 06:59 UTC"))
                })
    except Exception:
        pass

    # 7. FastConnect & IPSec VPNs (with CPE IP, Tunnel 1 & 2 status, Routing BGP/Static, and Static/Advertised Routes)
    try:
        ipsec_resp = net_client.list_ip_sec_connections(cid)
        for ipsec in ipsec_resp.data:
            if ipsec.lifecycle_state in ["AVAILABLE", "PROVISIONING"]:
                cpe_id = getattr(ipsec, "cpe_id", None)
                cpe_ip = None
                cpe_name = None
                if cpe_id:
                    try:
                        cpe_obj = net_client.get_cpe(cpe_id).data
                        cpe_ip = getattr(cpe_obj, "ip_address", None)
                        cpe_name = getattr(cpe_obj, "display_name", None)
                    except Exception:
                        pass

                tunnels = []
                try:
                    t_resp = net_client.list_ip_sec_connection_tunnels(ipsec.id).data
                    for t in t_resp:
                        bgp_info = getattr(t, "bgp_session_info", None)
                        tunnels.append({
                            "id": getattr(t, "id", None),
                            "display_name": getattr(t, "display_name", "Tunnel"),
                            "status": getattr(t, "status", "UNKNOWN"),
                            "lifecycle_state": getattr(t, "lifecycle_state", "UNKNOWN"),
                            "vpn_ip": getattr(t, "vpn_ip", None),
                            "cpe_ip": getattr(t, "cpe_ip", cpe_ip),
                            "routing": getattr(t, "routing", "STATIC"),
                            "ike_version": getattr(t, "ike_version", None),
                            "bgp_session_info": {
                                "bgp_state": getattr(bgp_info, "bgp_state", None),
                                "customer_bgp_asn": getattr(bgp_info, "customer_bgp_asn", None),
                                "oracle_bgp_asn": getattr(bgp_info, "oracle_bgp_asn", None),
                                "customer_interface_ip": getattr(bgp_info, "customer_interface_ip", None),
                                "oracle_interface_ip": getattr(bgp_info, "oracle_interface_ip", None)
                            } if bgp_info else None
                        })
                except Exception:
                    pass

                res["gateways"]["ipsec_connections"].append({
                    "id": ipsec.id,
                    "display_name": ipsec.display_name,
                    "compartment_id": cid,
                    "lifecycle_state": ipsec.lifecycle_state,
                    "drg_id": getattr(ipsec, "drg_id", None),
                    "cpe_id": cpe_id,
                    "cpe_name": cpe_name,
                    "cpe_ip": cpe_ip,
                    "static_routes": list(getattr(ipsec, "static_routes", []) or []),
                    "tunnels": tunnels,
                    "gateway_type": "ipsec_connections"
                })
    except Exception:
        pass

    try:
        fc_resp = net_client.list_virtual_circuits(cid)
        for fc in fc_resp.data:
            if fc.lifecycle_state == "PROVISIONED":
                res["gateways"]["fastconnect_circuits"].append({
                    "id": fc.id,
                    "display_name": fc.display_name,
                    "gateway_id": getattr(fc, "gateway_id", None),
                    "bandwidth_shape_name": getattr(fc, "bandwidth_shape_name", None),
                    "gateway_type": "fastconnect_circuits"
                })
    except Exception:
        pass

    # 8. Compute Instances with detailed VNICs & attached NSGs
    try:
        inst_resp = compute_client.list_instances(cid)
        for inst in inst_resp.data:
            if inst.lifecycle_state in ["RUNNING", "STOPPED", "STARTING"]:
                vnics = []
                inst_subnet_ids = []
                try:
                    vnic_atts = compute_client.list_vnic_attachments(cid, instance_id=inst.id)
                    for va in vnic_atts.data:
                        if va.lifecycle_state == "ATTACHED":
                            try:
                                vnic_obj = net_client.get_vnic(va.vnic_id).data
                                sub_id = vnic_obj.subnet_id
                                if sub_id:
                                    inst_subnet_ids.append(sub_id)

                                pub_ip = getattr(vnic_obj, "public_ip", None)
                                # Check floating IP
                                ip_type = "Reserved (Floating IP)" if pub_ip else "Private"

                                vnics.append({
                                    "vnic_id": vnic_obj.id,
                                    "display_name": getattr(vnic_obj, "display_name", "Primary VNIC"),
                                    "is_primary": getattr(vnic_obj, "is_primary", True),
                                    "mac_address": getattr(vnic_obj, "mac_address", None),
                                    "hostname": getattr(vnic_obj, "hostname_label", None),
                                    "subnet_id": sub_id,
                                    "private_ip": vnic_obj.private_ip,
                                    "public_ip": pub_ip,
                                    "ip_type": ip_type,
                                    "nsg_ids": getattr(vnic_obj, "nsg_ids", []) or []
                                })
                            except Exception:
                                pass
                except Exception:
                    pass

                primary_vnic = next((v for v in vnics if v.get("is_primary")), vnics[0] if vnics else {})

                # Resolve OS image name for instance
                image_name = None
                try:
                    img_id = getattr(inst, "image_id", None)
                    if not img_id and hasattr(inst, "source_details") and inst.source_details:
                        img_id = getattr(inst.source_details, "image_id", None)
                    if img_id:
                        image_name = get_cached_image_name(compute_client, img_id)
                except Exception:
                    pass

                res["compute_instances"].append({
                    "id": inst.id,
                    "display_name": inst.display_name,
                    "workload_type": "VM",
                    "shape": inst.shape,
                    "image_name": image_name,
                    "lifecycle_state": inst.lifecycle_state,
                    "compartment_id": cid,
                    "subnet_ids": inst_subnet_ids,
                    "vnics": vnics,
                    "primary_vnic": primary_vnic,
                    "private_ips": [v["private_ip"] for v in vnics if v.get("private_ip")],
                    "public_ips": [v["public_ip"] for v in vnics if v.get("public_ip")]
                })
    except Exception:
        pass

    # 9. Application Load Balancers & Network Load Balancers + WAF Policies
    res["load_balancers"] = []
    waf_by_lb = {}
    try:
        waf_client = oci.waf.WafClient(config)
        wafs = waf_client.list_web_app_firewalls(cid).data
        for w in wafs:
            if getattr(w, "lifecycle_state", "") in ["ACTIVE", "CREATING", "UPDATING"]:
                lb_id = getattr(w, "load_balancer_id", None)
                if lb_id:
                    waf_by_lb[lb_id] = {
                        "id": w.id,
                        "display_name": w.display_name,
                        "lifecycle_state": w.lifecycle_state,
                        "policy_id": getattr(w, "web_app_firewall_policy_id", None)
                    }
    except Exception:
        pass

    try:
        lb_client = oci.load_balancer.LoadBalancerClient(config)
        lbs = lb_client.list_load_balancers(cid).data
        for lb in lbs:
            if lb.lifecycle_state in ["ACTIVE", "CREATING"]:
                listeners = []
                for l_name, l_obj in getattr(lb, "listeners", {}).items():
                    ssl_cfg = getattr(l_obj, "ssl_configuration", None)
                    proto = getattr(l_obj, "protocol", "HTTP")
                    has_ssl = (ssl_cfg is not None) or ("HTTPS" in str(proto).upper())
                    listeners.append({
                        "name": l_name,
                        "protocol": proto,
                        "port": l_obj.port,
                        "has_ssl": has_ssl,
                        "ssl_certificate": getattr(ssl_cfg, "certificate_name", None) if ssl_cfg else None,
                        "default_backend_set_name": getattr(l_obj, "default_backend_set_name", "")
                    })

                backend_sets = []
                for bs_name, bs_obj in getattr(lb, "backend_sets", {}).items():
                    # Fetch live backend set health and per-backend status
                    bs_health_status = "UNKNOWN"
                    backend_health_map = {}
                    try:
                        bsh = lb_client.get_backend_set_health(lb.id, bs_name).data
                        bs_health_status = getattr(bsh, "status", "UNKNOWN")
                        for crit_id in (getattr(bsh, "critical_state_backend_names", []) or []):
                            backend_health_map[crit_id] = "CRITICAL"
                        for warn_id in (getattr(bsh, "warning_state_backend_names", []) or []):
                            backend_health_map[warn_id] = "WARNING"
                        for unk_id in (getattr(bsh, "unknown_state_backend_names", []) or []):
                            backend_health_map[unk_id] = "UNKNOWN"
                    except Exception:
                        pass

                    backends = []
                    for b in getattr(bs_obj, "backends", []):
                        b_key = f"{b.ip_address}:{b.port}"
                        b_status = backend_health_map.get(b_key)
                        b_reason = None
                        probe_src_ip = None
                        probe_ts = None
                        try:
                            bh = lb_client.get_backend_health(lb.id, bs_name, b_key).data
                            if not b_status:
                                b_status = getattr(bh, "status", "OK")
                            hc_results = getattr(bh, "health_check_results", []) or []
                            for hcr in hc_results:
                                if not probe_src_ip:
                                    probe_src_ip = getattr(hcr, "source_ip_address", None)
                                if not probe_ts and getattr(hcr, "timestamp", None):
                                    probe_ts = str(getattr(hcr, "timestamp", ""))
                                hc_st = getattr(hcr, "health_check_status", None)
                                if hc_st and str(hc_st).upper() != "OK" and not b_reason:
                                    b_reason = str(hc_st).replace("_", " ").title()
                        except Exception:
                            if not b_status:
                                b_status = "OK" if bs_health_status == "OK" else "UNKNOWN"
                        if not b_reason and b_status in ["CRITICAL", "WARNING"]:
                            b_reason = f"Health check {b_status.lower()}"
                        backends.append({
                            "ip_address": b.ip_address,
                            "port": b.port,
                            "weight": getattr(b, "weight", 1),
                            "status": b_status,
                            "health_reason": b_reason,
                            "probe_source_ip": probe_src_ip,
                            "probe_timestamp": probe_ts
                        })
                    hc = getattr(bs_obj, "health_checker", None)
                    backend_sets.append({
                        "name": bs_name,
                        "policy": bs_obj.policy,
                        "status": bs_health_status,
                        "backends": backends,
                        "health_check": {
                            "protocol": getattr(hc, "protocol", "HTTP"),
                            "port": getattr(hc, "port", 80),
                            "url_path": getattr(hc, "url_path", "/")
                        } if hc else None
                    })

                ips = [ip.ip_address for ip in getattr(lb, "ip_addresses", [])]
                res["load_balancers"].append({
                    "id": lb.id,
                    "display_name": lb.display_name,
                    "workload_type": "ALB",
                    "shape": lb.shape_name,
                    "is_private": lb.is_private,
                    "lifecycle_state": lb.lifecycle_state,
                    "compartment_id": cid,
                    "subnet_ids": getattr(lb, "subnet_ids", []),
                    "ip_addresses": ips,
                    "private_ips": ips if lb.is_private else [],
                    "public_ips": [] if lb.is_private else ips,
                    "listeners": listeners,
                    "backend_sets": backend_sets,
                    "nsg_ids": getattr(lb, "network_security_group_ids", []) or [],
                    "waf": waf_by_lb.get(lb.id)
                })
    except Exception:
        pass

    return res

def discover_all_resources(creds: Dict[str, Any], region_override: Optional[str] = None, compartment_filter: Optional[str] = None) -> Dict[str, Any]:
    config, _ = build_oci_config(creds)
    if region_override:
        config["region"] = region_override

    update_scan_progress(5, "IAM & Authentication", f"Authenticating tenancy in region {config.get('region')}...", {
        "compartments": 0, "vcns": 0, "subnets": 0, "gateways": 0, "instances": 0
    })

    identity_client = oci.identity.IdentityClient(config)
    tenancy_id = config["tenancy"]
    tenancy_name = creds.get("tenancy_name") or "Tenancy"

    try:
        tenancy_resp = identity_client.get_tenancy(tenancy_id)
        tenancy_name = getattr(tenancy_resp.data, "name", tenancy_name)
    except Exception:
        pass

    update_scan_progress(15, "Compartment Discovery", f"Tenancy: {tenancy_name}. Enumerating accessible compartments...", {
        "compartments": 1, "vcns": 0, "subnets": 0, "gateways": 0, "instances": 0
    })

    compartments = [{
        "id": tenancy_id,
        "name": f"{tenancy_name} (Root)",
        "compartment_id": None,
        "description": "Root Tenancy Compartment",
        "lifecycle_state": "ACTIVE"
    }]

    try:
        comp_response = identity_client.list_compartments(
            tenancy_id,
            compartment_id_in_subtree=True,
            access_level="ACCESSIBLE",
            lifecycle_state="ACTIVE"
        )
        for c in comp_response.data:
            compartments.append({
                "id": c.id,
                "name": c.name,
                "compartment_id": c.compartment_id,
                "description": c.description,
                "lifecycle_state": c.lifecycle_state
            })
    except Exception as e:
        logger.warning(f"Could not list child compartments recursively: {e}")

    target_compartments = compartments
    if compartment_filter and compartment_filter != "ALL":
        target_compartments = [c for c in compartments if c["id"] == compartment_filter]
        if not target_compartments:
            target_compartments = compartments

    # ALWAYS prioritize the Root Tenancy compartment first so live resources are scanned and counted immediately!
    target_compartments.sort(key=lambda c: 0 if not c.get("compartment_id") or "Root" in c.get("name", "") else 1)

    total_comps_count = len(compartments)
    update_scan_progress(25, "Compartments Resolved", f"Discovered {total_comps_count} total compartments in tenancy. Scanning live OCI resources...", {
        "compartments": total_comps_count, "vcns": 0, "subnets": 0, "gateways": 0, "instances": 0
    })

    all_vcns = []
    all_subnets = []
    all_route_tables = []
    all_security_lists = []
    all_nsgs = []
    all_gateways = {
        "internet_gateways": [],
        "nat_gateways": [],
        "service_gateways": [],
        "local_peering_gateways": [],
        "drgs": [],
        "drg_attachments": [],
        "ipsec_connections": [],
        "fastconnect_circuits": []
    }
    all_compute = []
    all_lbs = []

    completed_count = 0
    total_target = len(target_compartments)

    with ThreadPoolExecutor(max_workers=8) as executor:
        futures = {executor.submit(_scan_single_compartment, config, comp): comp for comp in target_compartments}
        for future in as_completed(futures):
            comp_obj = futures[future]
            completed_count += 1
            try:
                comp_result = future.result()
                all_vcns.extend(comp_result["vcns"])
                all_subnets.extend(comp_result["subnets"])
                all_route_tables.extend(comp_result["route_tables"])
                all_security_lists.extend(comp_result["security_lists"])
                all_nsgs.extend(comp_result["nsgs"])
                for gw_key in all_gateways:
                    all_gateways[gw_key].extend(comp_result["gateways"].get(gw_key, []))
                all_compute.extend(comp_result["compute_instances"])
                all_lbs.extend(comp_result.get("load_balancers", []))
            except Exception as e:
                logger.error(f"Error querying compartment: {e}")

            pct = 30 + int((completed_count / max(total_target, 1)) * 55)
            total_gws = sum(len(v) for v in all_gateways.values())
            comp_name = comp_obj.get("name", "Compartment")
            
            update_scan_progress(
                pct,
                "Querying Resources",
                f"Scanned {comp_name} ({completed_count}/{total_target}) | Live Total: {len(all_vcns)} VCNs, {len(all_subnets)} subnets, {total_gws} gateways, {len(all_compute)} VMs",
                {
                    "compartments": total_comps_count,
                    "total_compartments": total_target,
                    "scanned_compartments": completed_count,
                    "vcns": len(all_vcns),
                    "subnets": len(all_subnets),
                    "gateways": total_gws,
                    "instances": len(all_compute) + len(all_lbs)
                }
            )

    update_scan_progress(
        90,
        "Topology Synthesis",
        f"Synthesizing network topology graph with {len(all_vcns)} VCNs and routing links...",
        {
            "compartments": len(compartments),
            "vcns": len(all_vcns),
            "subnets": len(all_subnets),
            "gateways": sum(len(v) for v in all_gateways.values()),
            "instances": len(all_compute) + len(all_lbs)
        }
    )

    return {
        "tenancy": {
            "id": tenancy_id,
            "name": tenancy_name,
            "region": config["region"]
        },
        "compartments": compartments,
        "vcns": all_vcns,
        "subnets": all_subnets,
        "route_tables": all_route_tables,
        "security_lists": all_security_lists,
        "nsgs": all_nsgs,
        "gateways": all_gateways,
        "compute_instances": all_compute,
        "databases": [],
        "load_balancers": all_lbs
    }


def diagnose_lb_backend_logs(
    lb_id: str,
    bs_name: str,
    backend_ip: str,
    backend_port: int,
    hc_port: int = 80,
    compartment_id: Optional[str] = None
) -> Dict[str, Any]:
    """
    Live OCI check for a Load Balancer backend:
    1. Queries live LB get_backend_health() for HealthCheckResult (probe source IP, status, timestamp).
    2. Queries OCI Logging (LogSearchClient) for VCN Flow Logs / LB Logs in the compartment
       to validate if LB IP / probe IP is hitting the backend IP.
    """
    from datetime import datetime, timedelta, timezone

    creds = get_saved_credentials()
    if not creds:
        return {
            "logs_checked": False,
            "logs_enabled": False,
            "hitting_backend": None,
            "log_summary": "OCI credentials not configured.",
            "log_samples": []
        }

    config, _fp = build_oci_config(creds)
    if not config or not config.get("tenancy"):
        return {
            "logs_checked": False,
            "logs_enabled": False,
            "hitting_backend": None,
            "log_summary": "Invalid OCI configuration.",
            "log_samples": []
        }

    probe_source_ip = None
    probe_status = None
    probe_reason = None
    probe_timestamp = None

    try:
        lb_client = oci.load_balancer.LoadBalancerClient(config)
        bh = lb_client.get_backend_health(lb_id, bs_name, f"{backend_ip}:{backend_port}").data
        probe_status = getattr(bh, "status", None)
        for hcr in (getattr(bh, "health_check_results", []) or []):
            if not probe_source_ip:
                probe_source_ip = getattr(hcr, "source_ip_address", None)
            if not probe_timestamp and getattr(hcr, "timestamp", None):
                probe_timestamp = str(getattr(hcr, "timestamp", ""))
            hc_st = getattr(hcr, "health_check_status", None)
            if hc_st and str(hc_st).upper() != "OK" and not probe_reason:
                probe_reason = str(hc_st).replace("_", " ").title()
    except Exception as e:
        logger.warning(f"Live get_backend_health error: {e}")

    # Query OCI Logging (VCN Flow Logs / LB Access & Error Logs) in compartment
    target_comp = compartment_id or creds.get("tenancy_ocid")
    logs_enabled = False
    log_hits = 0
    hitting_backend = None
    log_samples: List[str] = []
    log_summary = ""

    try:
        log_mgmt = oci.logging.LoggingManagementClient(config)
        log_groups = log_mgmt.list_log_groups(target_comp).data
        if log_groups:
            logs_enabled = True
            search_client = oci.loggingsearch.LogSearchClient(config)
            now_utc = datetime.now(timezone.utc)
            start_utc = now_utc - timedelta(minutes=60)
            search_query = f'search "{target_comp}" | where (data.destinationAddress = \'{backend_ip}\' or data.backendEndpoint like \'*{backend_ip}*\')'
            req = oci.loggingsearch.models.SearchLogsDetails(
                time_start=start_utc,
                time_end=now_utc,
                search_query=search_query,
                is_return_field_info=False
            )
            resp = search_client.search_logs(req, limit=10).data
            results = getattr(resp, "results", []) or []
            log_hits = len(results)
            if log_hits > 0:
                hitting_backend = True
                for item in results[:3]:
                    d = getattr(item, "data", {}) or {}
                    log_samples.append(json.dumps(d)[:240])
                log_summary = f"OCI Logs: {log_hits} log entries confirmed traffic hitting {backend_ip} in the last 60m."
            else:
                hitting_backend = False
                log_summary = f"OCI Log Groups exist ({len(log_groups)}), but 0 log hits for {backend_ip} in the last 60m."
        else:
            log_summary = "No OCI Log Groups / VCN Flow Logs enabled in this compartment."
    except Exception as e:
        logger.info(f"OCI LogSearch notice: {e}")
        log_summary = "OCI VCN Flow Logs / LB Logs not enabled or accessible in this compartment."

    # Enrich with live HealthCheckResult probe status
    if probe_source_ip:
        probe_note = f"Live LB HealthCheckResult confirms Oracle LB probe ({probe_source_ip}) → {backend_ip}:{hc_port} [{probe_reason or probe_status or 'CHECKED'}]."
    else:
        probe_note = f"Live LB HealthCheckResult status: {probe_status or 'UNKNOWN'} ({probe_reason or 'No probe details'})."

    return {
        "logs_checked": True,
        "logs_enabled": logs_enabled,
        "hitting_backend": hitting_backend if hitting_backend is not None else (probe_source_ip is not None),
        "log_hits": log_hits,
        "log_summary": f"{log_summary} {probe_note}".strip(),
        "log_samples": log_samples,
        "probe_source_ip": probe_source_ip,
        "probe_status": probe_status,
        "probe_reason": probe_reason,
        "probe_timestamp": probe_timestamp
    }
