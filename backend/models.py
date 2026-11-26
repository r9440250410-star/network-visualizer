from typing import Optional, List, Dict, Any
from pydantic import BaseModel, Field

class OCICredentialsRequest(BaseModel):
    tenancy_ocid: str = Field(..., description="Tenancy OCID starting with ocid1.tenancy.oc1..")
    user_ocid: str = Field(..., description="User OCID starting with ocid1.user.oc1..")
    fingerprint: str = Field(..., description="API key fingerprint, e.g. 20:3b:97:...")
    private_key: str = Field(..., description="Private key PEM content")
    region: str = Field(..., description="OCI Region identifier, e.g. us-ashburn-1, ap-mumbai-1")
    passphrase: Optional[str] = Field(None, description="Optional private key passphrase")

class AuthStatusResponse(BaseModel):
    is_authenticated: bool
    tenancy_name: Optional[str] = None
    tenancy_ocid: Optional[str] = None
    username: Optional[str] = None
    user_ocid: Optional[str] = None
    region: Optional[str] = None
    last_scanned: Optional[str] = None

class DiscoverRequest(BaseModel):
    region: Optional[str] = None
    compartment_id: Optional[str] = None
