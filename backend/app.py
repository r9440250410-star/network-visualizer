import os
import json
import logging
from datetime import datetime
from typing import Optional, Dict, Any

from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from backend.models import OCICredentialsRequest, AuthStatusResponse, DiscoverRequest
from backend.oci_service import (
    test_oci_connection,
    save_credentials,
    get_saved_credentials,
    remove_credentials,
    discover_all_resources,
    sanitize_and_inspect_key,
    diagnose_lb_backend_logs
)
from backend.graph_builder import build_topology_graph
from backend.network_tracer import trace_network_path
from backend.database import (
    get_state, set_state, get_all_state,
    update_scan_progress, get_scan_progress,
    log_activity
)

app = FastAPI(title="Oracle Cloud Network Visualizer", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "frontend")
CACHE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config")
LATEST_SCAN_FILE = os.path.join(CACHE_DIR, "latest_scan.json")

OCI_REGIONS = [
    {"id": "ap-hyderabad-1", "name": "India South (Hyderabad)", "realm": "OC1"},
    {"id": "ap-mumbai-1", "name": "India West (Mumbai)", "realm": "OC1"},
    {"id": "us-ashburn-1", "name": "US East (Ashburn)", "realm": "OC1"},
    {"id": "us-phoenix-1", "name": "US West (Phoenix)", "realm": "OC1"},
    {"id": "us-sanjose-1", "name": "US West (San Jose)", "realm": "OC1"},
    {"id": "eu-frankfurt-1", "name": "Germany Central (Frankfurt)", "realm": "OC1"},
    {"id": "eu-amsterdam-1", "name": "Netherlands Northwest (Amsterdam)", "realm": "OC1"},
    {"id": "uk-london-1", "name": "UK South (London)", "realm": "OC1"},
    {"id": "ap-singapore-1", "name": "Singapore (Singapore)", "realm": "OC1"},
    {"id": "ap-tokyo-1", "name": "Japan East (Tokyo)", "realm": "OC1"},
    {"id": "ap-sydney-1", "name": "Australia East (Sydney)", "realm": "OC1"},
    {"id": "me-dubai-1", "name": "UAE East (Dubai)", "realm": "OC1"},
    {"id": "me-jeddah-1", "name": "Saudi Arabia West (Jeddah)", "realm": "OC1"},
    {"id": "sa-saopaulo-1", "name": "Brazil East (Sao Paulo)", "realm": "OC1"},
    {"id": "ca-toronto-1", "name": "Canada Southeast (Toronto)", "realm": "OC1"}
]

class KeyInspectRequest(BaseModel):
    private_key: str
    passphrase: Optional[str] = None

@app.post("/api/auth/inspect-key")
def inspect_key(req: KeyInspectRequest):
    """Inspects and computes exact OCI fingerprint from user's private key."""
    cleaned, fp, err = sanitize_and_inspect_key(req.private_key, req.passphrase)
    if err:
        return {"valid": False, "error": err, "fingerprint": None}
    return {
        "valid": True,
        "error": None,
        "cleaned_key": cleaned,
        "fingerprint": fp
    }

@app.get("/api/regions")
def get_regions():
    return {"regions": OCI_REGIONS}

@app.get("/api/auth/status")
def get_auth_status() -> AuthStatusResponse:
    saved = get_saved_credentials()
    if not saved:
        return AuthStatusResponse(is_authenticated=False)

    last_scanned = None
    if os.path.exists(LATEST_SCAN_FILE):
        try:
            mtime = os.path.getmtime(LATEST_SCAN_FILE)
            last_scanned = datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M:%S")
        except Exception:
            pass

    return AuthStatusResponse(
        is_authenticated=True,
        tenancy_name=saved.get("tenancy_name"),
        tenancy_ocid=saved.get("tenancy_ocid"),
        username=saved.get("username"),
        user_ocid=saved.get("user_ocid"),
        region=saved.get("region"),
        last_scanned=last_scanned
    )

@app.post("/api/auth/test")
def test_authentication(creds: OCICredentialsRequest):
    try:
        result = test_oci_connection(creds.model_dump())
        return result
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

@app.post("/api/auth/save")
def save_auth(creds: OCICredentialsRequest):
    try:
        test_result = test_oci_connection(creds.model_dump())
        save_credentials(
            creds.model_dump(),
            tenancy_name=test_result["tenancy_name"],
            username=test_result["username"]
        )
        log_activity("AUTH_SAVED", f"Saved credentials for tenancy {test_result['tenancy_name']}")
        return {
            "success": True,
            "message": "Credentials validated and saved successfully",
            "tenancy_name": test_result["tenancy_name"],
            "username": test_result["username"],
            "tenancy_ocid": test_result["tenancy_ocid"],
            "user_ocid": test_result["user_ocid"],
            "region": test_result["region"]
        }
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

@app.delete("/api/auth/remove")
def delete_auth():
    remove_credentials()
    set_state("latest_topology", None)
    set_state("node_positions", {})
    update_scan_progress(0, "Ready", "Credentials removed", counts={}, status="IDLE")
    log_activity("AUTH_REMOVED", "User removed credentials and cleared topology cache")
    if os.path.exists(LATEST_SCAN_FILE):
        try:
            os.remove(LATEST_SCAN_FILE)
        except Exception:
            pass
    return {"success": True, "message": "Credentials removed"}

@app.post("/api/discover")
def discover_network(req: DiscoverRequest = DiscoverRequest()):
    saved = get_saved_credentials()
    if not saved:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No OCI credentials found. Please authenticate and save credentials in Settings."
        )

    try:
        region = req.region or saved.get("region")
        raw_resources = discover_all_resources(
            saved,
            region_override=region,
            compartment_filter=req.compartment_id
        )
        graph = build_topology_graph(raw_resources)

        try:
            with open(LATEST_SCAN_FILE, "w", encoding="utf-8") as f:
                json.dump(graph, f, indent=2)
        except Exception:
            pass

        # Calculate final counts and save to local persistent DB
        summary = graph.get("summary", {})
        vcns_count = summary.get("total_vcns")
        if vcns_count is None:
            vcns_count = sum(len(c.get("vcns", [])) for c in graph.get("compartments", []))
            subnets_count = sum(sum(len(v.get("subnets", [])) for v in c.get("vcns", [])) for c in graph.get("compartments", []))
            gateways_count = sum(sum(len(v.get("gateways", [])) for v in c.get("vcns", [])) for c in graph.get("compartments", []))
            instances_count = sum(sum(sum(len(s.get("resources", [])) for s in v.get("subnets", [])) for v in c.get("vcns", [])) for c in graph.get("compartments", []))
        else:
            subnets_count = summary.get("total_subnets", 0)
            gateways_count = summary.get("total_gateways", 0)
            instances_count = summary.get("total_compute", 0) + summary.get("total_databases", 0) + summary.get("total_load_balancers", 0)

        counts = {
            "compartments": summary.get("total_compartments", len(graph.get("compartments", []))),
            "vcns": vcns_count,
            "subnets": subnets_count,
            "gateways": gateways_count,
            "instances": instances_count
        }

        scan_time_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        update_scan_progress(100, "Discovery Finished", f"Successfully mapped {vcns_count} VCNs, {subnets_count} subnets, {gateways_count} gateways, {instances_count} compute instances.", counts, status="COMPLETED")
        set_state("latest_topology", graph)
        set_state("last_scanned_at", scan_time_str)
        log_activity("NETWORK_SCAN", f"Mapped {vcns_count} VCNs and {subnets_count} subnets in {region}")

        return {
            "success": True,
            "scanned_at": scan_time_str,
            "data": graph
        }
    except Exception as e:
        update_scan_progress(0, "Discovery Failed", str(e), status="FAILED")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Discovery failed: {str(e)}")

class UIStateUpdateRequest(BaseModel):
    theme: Optional[str] = None
    active_compartment: Optional[str] = None
    node_positions: Optional[Dict[str, Any]] = None
    viewport: Optional[Dict[str, Any]] = None

@app.get("/api/state")
def get_app_state():
    """Returns consolidated state from local store DB for cross-browser synchronization."""
    saved_creds = get_saved_credentials()
    has_creds = bool(saved_creds and saved_creds.get("fingerprint"))
    
    topo = None
    if os.path.exists(LATEST_SCAN_FILE):
        try:
            with open(LATEST_SCAN_FILE, "r", encoding="utf-8") as f:
                topo = json.load(f)
        except Exception:
            pass
    if not topo:
        topo = get_state("latest_topology", None)

    return {
        "auth": {
            "is_authenticated": has_creds,
            "tenancy_name": saved_creds.get("tenancy_name") if saved_creds else None,
            "user_name": saved_creds.get("user_name") if saved_creds else None,
            "region": saved_creds.get("region") if saved_creds else None,
            "tenancy_id": saved_creds.get("tenancy_id") if saved_creds else None,
            "user_id": saved_creds.get("user_id") if saved_creds else None,
            "last_scanned": get_state("last_scanned_at", None)
        },
        "theme": get_state("theme", "light"),
        "active_compartment": get_state("active_compartment", "ALL"),
        "node_positions": get_state("node_positions", {}),
        "viewport": get_state("viewport", {"scale": 0.9, "panX": 50, "panY": 30}),
        "scan_progress": get_scan_progress(),
        "has_topology": bool(topo),
        "topology": topo,
        "state_version": get_state("state_version", 1)
    }

@app.post("/api/state")
def update_app_state(req: UIStateUpdateRequest):
    """Saves user changes to local store DB so all tabs/browsers stay synchronized."""
    current_ver = get_state("state_version", 1) or 1
    if req.theme is not None:
        set_state("theme", req.theme)
    if req.active_compartment is not None:
        set_state("active_compartment", req.active_compartment)
    if req.node_positions is not None:
        set_state("node_positions", req.node_positions)
    if req.viewport is not None:
        set_state("viewport", req.viewport)
    
    new_ver = current_ver + 1
    set_state("state_version", new_ver)
    return {"success": True, "state_version": new_ver}

@app.get("/api/scan/progress")
def get_live_scan_progress():
    """Returns live percentage and resource counters from local store DB."""
    return get_scan_progress()

class TraceFlowApiRequest(BaseModel):
    source_resource_id: str
    destination: str
    destination_type: str = "ip"  # "ip" or "instance"
    protocol: str = "TCP"
    port: int = 443

@app.post("/api/network/trace")
def api_trace_network_flow(req: TraceFlowApiRequest):
    if not os.path.exists(LATEST_SCAN_FILE):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No topology scan available. Please scan tenancy first.")
    try:
        with open(LATEST_SCAN_FILE, "r", encoding="utf-8") as f:
            topology = json.load(f)
        result = trace_network_path(
            topology,
            source_resource_id=req.source_resource_id,
            destination=req.destination,
            destination_type=req.destination_type,
            protocol=req.protocol,
            port=req.port
        )
        return result
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Flow trace failed: {str(e)}")


class LbBackendDiagnoseRequest(BaseModel):
    lb_id: str
    bs_name: str
    backend_ip: str
    backend_port: int
    hc_port: int = 80
    compartment_id: Optional[str] = None


@app.post("/api/lb/backend-diagnose")
def api_diagnose_lb_backend(req: LbBackendDiagnoseRequest):
    try:
        return diagnose_lb_backend_logs(
            lb_id=req.lb_id,
            bs_name=req.bs_name,
            backend_ip=req.backend_ip,
            backend_port=req.backend_port,
            hc_port=req.hc_port,
            compartment_id=req.compartment_id
        )
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Backend diagnose failed: {str(e)}")

@app.get("/api/topology")
def get_cached_topology():
    if os.path.exists(LATEST_SCAN_FILE):
        try:
            with open(LATEST_SCAN_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            return {"has_data": True, "data": data}
        except Exception:
            pass
    db_topo = get_state("latest_topology", None)
    if db_topo:
        return {"has_data": True, "data": db_topo}
    return {"has_data": False, "data": None}

if os.path.exists(FRONTEND_DIR):
    app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")

    @app.get("/")
    def serve_index():
        return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))
