# Features Overview

InfraPlot organizes day-to-day infrastructure operations into three clear areas in the sidebar: **Project management**, **Office management**, and **Administration**.

---

## 1. Project Management

### Overview
- Unified, collapsible tree table grouping all servers by project with status filters (`All`, `Attention`, `Active`, `Maintenance`, `Decommissioned`).
- Proactive triage automatically highlights servers that are overdue for review, missing port declarations, or assigned to inactive owners.
- Instant global search (`⌘K` / `Ctrl+K`) across hostnames, IPs, VMIDs, projects, and owners.

### Projects
- **List & Grouped views**: Organize projects by custom project types (e.g., Customer, SaaS, Internal) with collapsible headers.
- **Project Overview**: KPI summary cards (Servers, vCPU/RAM totals, Open Alerts, Architecture Maps), combined About & Ownership panel, Servers grouped by custom **Server Groups** (or fallback role), and featured Server Map preview.
- **Servers**: Full hardware/VM specs, IP assignments, open ports, attached Security Groups, credentials vault (2FA-gated), and Excel/CSV import & export with downloadable templates.
- **Cloud & Network**:
  - **VPCs & Subnets**: Track CIDR blocks, regions, gateways, and subnet allocations.
  - **VPC Peerings**: Document cross-VPC peering links and routing.
  - **Security Groups**: Dedicated Inbound / Outbound rule tabs with resizable scrollable rule tables and clean modal editing.
  - **Firewall Rules**: Project-scoped firewall policies with Excel export.
  - **Cloud Services**: Managed databases, caches, load balancers, object storage, and file storage.

### Auto-Generated Server Map
- Interactive drag-and-drop topology canvas powered by live inventory data.
- **Auto-Gen from Cloud & Network**: Automatically lays out VPCs, Subnets, Peering connections, Security Group flows, Cloud Services, and Servers grouped by custom **Server Groups**.
- Automatic version history on every save + PNG / PDF export.

### Domains & SSL
- Track internal/external domains, DNS records, TLS certificate expiry alerts, and encrypted certificate file attachments.
- **Origin certificates behind a proxy**: for proxied domains (Cloudflare or another CDN) the expiry date comes from the origin server, read hourly at the record's target IP or a typed origin address, or from an uploaded certificate file. The proxy's own certificate is shown but never counted.

### Operational documents
- Each project keeps its documents in folders, which can hold files and other folders. The tree on the left shows the folders, and the right side shows what is in the open one.
- Any file type can be uploaded, up to 25 MB each, into a folder you choose or create on the spot. A whole folder can be uploaded with its subfolders.
- A folder with everything inside it can be downloaded as a ZIP, renamed, moved into another folder, or deleted.
- Description, status, tags, pinning and restricted access belong to the folder. A new folder starts with the access of the folder it is in.
- **View** opens a file in a window that can fill the screen. Word, Excel, PDF, image, Markdown and text files can be read there. Other types are download only.
- **Replace** uploads a new version of the same file type.
- **Quick edit** changes the text of Word paragraphs, Excel cells, and Markdown or text files. Word paragraphs with pictures or footnotes, and Excel formulas, dates and table headings, are edited in Office instead.
- Saving keeps the contents it replaces. The last five versions of a file can be downloaded or restored.

---

## 2. Office Management

- **Office IP**: Visual IPAM matrix for office VLANs & employee subnets with database-level duplicate IP prevention.
- **PCs & Devices**: IT asset tracking for laptops, workstations, monitors, and peripherals with handover history, A4 printable QR inventory labels, and Excel/CSV import/export.

---

## 3. Administration & Appearance

- **Reports**: Custom report builder with column picker, multi-condition filters (`Filter rows where`), saved templates, and Excel/CSV export.
- **Catalogs**: Manage reusable environments, server roles, OS images, locations, and vendors.
- **Users & RBAC**: Manage Super Admins, Admins, Project Admins, Members, API tokens (read-only, IP-restricted, rate-limited), and permission groups. Super Admins can view the app as another account (view-only, recorded in the audit log) to check what it may see.
- **System Settings**:
  - **Audit Log**: Immutable append-only history of every create/update/delete/reveal event.
  - **Backups**: Encrypted nightly backups with integrity verification and one-command restore.
  - **Appearance**: 18 curated theme color presets (plus custom hex), custom brand icon upload, and live workspace preview with explicit Save/Discard workflow.
  - **Alerts**: Webhook & notification rules with built-in SSRF protection.
