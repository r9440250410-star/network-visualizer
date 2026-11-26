# Oracle Cloud (OCI) Network Visualizer

A cloud network architecture and topology visualizer for Oracle Cloud Infrastructure (OCI).

## Features
- **Real OCI Engine (No Mock Data)**: Connects directly via OCI Python SDK to authenticate and discover live resources.
- **Hierarchical Compartment & Network Map**:
  - Root & Nested Compartments
  - Virtual Cloud Networks (VCNs) with CIDR allocations & DNS
  - Public vs. Private Subnets
  - Gateways: Internet Gateway (IGW), NAT Gateway, Service Gateway (SGW)
  - Peering & Transit: Local Peering Gateways (LPG), Dynamic Routing Gateways (DRG v2) & Attachments
  - Route Tables & Network Security Groups (NSGs) / Security Lists
  - Workloads: Compute Instances (with attached VNICs & IPs), Databases (Autonomous DB, DB Systems), Load Balancers
- **Interactive Routing Flow Simulator**:
  - Trace route rules from source to target (Inter-VCN transit, Internet, or intra-VCN) with animated flow paths.
- **Top-Right Authentication & Credentials Profile**:
  - Input Tenancy OCID, User OCID, Fingerprint, Region, and Private Key.
  - **"Test & Authenticate"**: Validates credentials against OCI Identity APIs.
  - **"Save Credentials"**: Only appears after successful authentication.
  - Clean profile view showing Tenancy Name and Username, with Edit and Remove actions.
- **Dark & Light Mode Switcher**:
  - One-click instant theme toggle on the top right.
- **Pan, Zoom & Search**:
  - Interactive canvas with auto-fit, zoom, and instant search filter.

## Quick Start
Double-click `start.bat` in this folder, or run:
```cmd
python run.py
```
The browser will automatically open at `http://localhost:8000`.
