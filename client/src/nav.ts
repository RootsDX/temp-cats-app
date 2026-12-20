import type { IconName } from "./components/Icons";

/** One place that describes the whole menu: the sidebar, its submenus, the horizontal tab bar on each page, and the (i) help text. */
export interface Leaf { to: string; label: string; icon?: IconName; perm?: string; need?: "global" | "admin" | "system" | "flag:spares_store" | "flag:analytics_dashboard"; badge?: "sync" | "approvals" }
export interface Section { id: string; title: string; icon: IconName; to: string; leaves: Leaf[]; sidebarSub?: boolean; need?: Leaf["need"]; perm?: string; group: "home" | "operations" | "chemicals" | "insight" | "team" | "admin" | "system" }

export const SECTIONS: Section[] = [
  { id: "assets", title: "Assets", icon: "assets", to: "/assets", group: "home", sidebarSub: true, leaves: [
    { to: "/assets", label: "Asset list", icon: "assets" }, { to: "/assets/new", label: "Register an asset", icon: "plus", perm: "asset.create" }, { to: "/scan", label: "Scan or find", icon: "scan" }] },
  { id: "licences", title: "Licences", icon: "licence", to: "/licences", group: "home", sidebarSub: true, leaves: [] },
  { id: "maintenance", title: "Maintenance", icon: "maintenance", to: "/maintenance", group: "operations", leaves: [] },
  { id: "spares", title: "Spares", icon: "spares", to: "/spares", group: "operations", need: "flag:spares_store", leaves: [] },
  { id: "approvals", title: "Approvals", icon: "approvals", to: "/approvals", group: "operations", sidebarSub: true, leaves: [
    { to: "/approvals", label: "All", icon: "approvals", badge: "approvals" }, { to: "/approvals?type=assets", label: "Asset reviews" }, { to: "/approvals?type=retirements", label: "Retirements" }, { to: "/approvals?type=transfers", label: "Transfers" }] },
  { id: "alerts", title: "Alerts", icon: "alerts", to: "/alerts", group: "operations", leaves: [] },
  { id: "calendar", title: "Calendar", icon: "calendar", to: "/calendar", group: "operations", leaves: [] },
  { id: "chemicals", title: "Chemicals", icon: "chemicals", to: "/chemicals", group: "chemicals", leaves: [] },
  { id: "analytics", title: "Analytics", icon: "analytics", to: "/analytics", group: "insight", need: "flag:analytics_dashboard", leaves: [] },
  { id: "reports", title: "Reports", icon: "reports", to: "/reports", group: "insight", leaves: [] },
  { id: "audit", title: "Audit log", icon: "audit", to: "/audit", group: "insight", perm: "audit.view", leaves: [] },
  { id: "cover", title: "Cover for leave", icon: "cover", to: "/delegations", group: "team", leaves: [] },
  { id: "sync", title: "Sync centre", icon: "sync", to: "/sync", group: "team", leaves: [] },
  { id: "import", title: "Bulk upload", icon: "upload", to: "/import", group: "team", leaves: [] },
  { id: "people", title: "People", icon: "users", to: "/admin/users", group: "admin", leaves: [
    { to: "/admin/users", label: "Users", icon: "users", perm: "user.manage" }, { to: "/admin/role-library", label: "Role library", icon: "book", perm: "user.manage" }, { to: "/admin/access-reviews", label: "Access reviews", icon: "users", need: "admin" }] },
  { id: "organisation", title: "Organisation", icon: "org", to: "/admin/org", group: "admin", need: "admin", leaves: [
    { to: "/admin/org", label: "Structure", icon: "org" }, { to: "/admin/countries", label: "Countries", icon: "globe" }, { to: "/admin/ops", label: "Operations", icon: "ops" }] },
  { id: "configuration", title: "Configuration", icon: "sliders", to: "/admin/categories", group: "admin", need: "global", leaves: [
    { to: "/admin/categories", label: "Categories", icon: "tags" }, { to: "/admin/alerts", label: "Alert rules", icon: "sliders" }, { to: "/admin/integrations", label: "Integrations", icon: "plug" }, { to: "/admin/assistant", label: "CATS Assistant", icon: "sparkle" }, { to: "/admin/currency", label: "Exchange rates", icon: "swap" }, { to: "/admin/platform", label: "Platform", icon: "platform" }] },
  { id: "setup", title: "Client setup", icon: "brand", to: "/admin/branding", group: "admin", need: "system", leaves: [
    { to: "/admin/branding", label: "Branding", icon: "brand", need: "system" }, { to: "/admin/industry", label: "Install packs", icon: "tags", need: "system" }] },
];

export const GROUP_TITLE: Record<Section["group"], string | undefined> = { home: undefined, operations: "Operations", chemicals: undefined, insight: "Insight", team: "Team and data", admin: "Administration", system: undefined };

/** Horizontal tab bar: the sibling pages that belong with the current one. */
export function tabsFor(path: string): { title: string; tabs: Leaf[] } | null {
  const strip = (to: string) => to.split("?")[0];
  const sec = SECTIONS.find((s) => s.leaves.some((l) => strip(l.to) === path));
  if (sec && sec.leaves.length > 1) return { title: sec.title, tabs: sec.leaves };
  const op = SECTIONS.filter((s) => s.group === "operations");
  if (op.some((s) => strip(s.to) === path)) return { title: "Operations", tabs: op.map((s) => ({ to: s.to, label: s.title, icon: s.icon, need: s.need, perm: s.perm })) };
  const ins = SECTIONS.filter((s) => s.group === "insight"); if (ins.some((s) => strip(s.to) === path)) return { title: "Insight", tabs: ins.map((s) => ({ to: s.to, label: s.title, icon: s.icon, need: s.need, perm: s.perm })) };
  const team = SECTIONS.filter((s) => s.group === "team"); if (team.some((s) => strip(s.to) === path)) return { title: "Team and data", tabs: team.map((s) => ({ to: s.to, label: s.title, icon: s.icon, need: s.need, perm: s.perm, badge: s.id === "sync" ? "sync" : undefined })) };
  return null;
}

export interface Info { title: string; purpose: string; can: string[]; who: string; tip?: string }
const I = (title: string, purpose: string, can: string[], who: string, tip?: string): Info => ({ title, purpose, can, who, tip });
/** Longest matching route prefix wins. */
export const INFO: [string, Info][] = [
  ["/assets/new", I("Register an asset", "Adds a new asset to the register. The category you choose decides which fields appear and which documents are required.", ["Choose a category and fill in its details", "Save a draft, or submit for review", "Keep working offline; the asset is sent when you reconnect"], "People who can create assets, usually Custodians and Department Admins.", "A second person must approve a submitted asset before it becomes active.")],
  ["/assets/", I("Asset record", "Everything about one asset: details, compliance, evidence, maintenance, transfers and its history.", ["Review the compliance position and expiry date", "Upload evidence and ask for it to be verified", "Plan maintenance, request a transfer, suspend or retire it"], "Anyone with access to the asset's unit; what you can change depends on your role.")],
  ["/assets", I("Asset list", "The register of every asset in your scope, with filters and saved views.", ["Search and filter by category, status, risk and expiry", "Open an asset or register a new one", "Export what you see"], "Everyone with access to assets.", "Press Ctrl+K to jump to an asset by name or number.")],
  ["/scan", I("Scan or find", "Finds an asset in seconds from its QR code or barcode, or by typing its number.", ["Point the camera at a tag", "Type or paste an asset number", "Open the asset straight away"], "Everyone with access to assets.")],
  ["/maintenance", I("Maintenance", "Plans, work orders and inspections that keep assets safe and compliant.", ["See what is due, overdue or in progress", "Start, record and complete a work order", "Create plans with an interval so the next job is raised for you"], "Custodians and Department Admins record work; managers watch the backlog.", "Overdue statutory inspections also appear on the dashboard and as alerts.")],
  ["/licences", I("Licences", "The register of every licence, permit and agreement, and the requests that create or renew them. Opening one shows it exactly like any other asset.", ["Pick a licence type from the menu to narrow the list", "Switch between the register and the requests", "Request a new licence or a renewal with its cost", "Approve or reject a request (someone other than the requester)", "Upload the licence copy and have it reviewed; an unreviewed copy is accepted after 30 days"], "Everyone with access to assets; approvers decide; administrators can reopen a licence.", "Approvers get a reminder every day until the copy is reviewed.")],
  ["/spares", I("Spares", "Spare parts and consumables, with quantities and reorder levels.", ["Receive stock and issue it against an asset or work order", "See which parts are low", "Raise reorder alerts to the store keeper"], "People who look after stores and maintenance.")],
  ["/approvals", I("Approvals", "Decisions that need a second person: new assets, retirements and suspensions, and transfers.", ["Use the tabs to focus on one type of request", "Approve, or reject with a reason", "You cannot decide something you submitted"], "Approvers and administrators.", "The numbers on each tab show what is waiting for a decision.")],
  ["/alerts", I("Alerts", "Warnings about expiring or expired obligations, overdue work, low stock and sync problems.", ["Acknowledge an alert to show you have seen it", "Open the asset behind it", "Alerts clear themselves when the cause is fixed"], "Everyone; you only see alerts addressed to you.")],
  ["/calendar", I("Calendar", "A month view of due dates, expiries and planned work.", ["Spot busy weeks early", "Open an item from the calendar", "Switch between months"], "Everyone with access to assets.")],
  ["/chemicals", I("Chemicals", "Chemical stock and movements: receipts, use, transfers and disposal, with hazard and storage checks.", ["Record a receipt, use or disposal", "Check the safety data sheet and storage class", "See low stock and incompatible storage warnings"], "People who handle or supervise chemicals.", "Disposal needs a manifest reference so it can be traced.")],
  ["/analytics", I("Analytics", "Trends and patterns across your assets: compliance over time and where problems cluster.", ["Compare units, categories and periods", "Spot the most overdue categories", "Open the assets behind a chart"], "Managers and administrators.")],
  ["/reports", I("Reports", "Build, save, schedule and export reports.", ["Pick fields and filters and run a report", "Export to Excel, CSV or PDF", "Schedule a report to arrive by email"], "People who can view or export data.")],
  ["/audit", I("Audit log", "A sealed record of who did what and when.", ["Filter by person, asset or action", "Export for an auditor", "Check that the log has not been tampered with"], "Auditors and administrators.")],
  ["/delegations", I("Cover for leave", "Hand your approvals or duties to a colleague while you are away, for a set period.", ["Choose who covers and for how long", "End the cover early", "See who is covering for whom"], "Anyone with approval or custody duties.")],
  ["/sync", I("Sync centre", "What is waiting to be sent from this device, and what needs attention.", ["See queued changes", "Retry or resolve conflicts", "Erase offline data from this device"], "Everyone.", "Your changes are safe on the device until they sync.")],
  ["/import", I("Bulk upload", "Loads many assets at once from a spreadsheet.", ["Download the template", "Upload and preview; fix any rows with problems", "Commit when the preview is clean"], "People who can create assets.")],
  ["/admin/role-library", I("Role library", "A plain-language reference of every role: what it is for, who usually holds it and exactly what it allows.", ["Compare roles side by side", "See how many people hold each role", "Choose the right role before adding a user"], "People who manage users.")],
  ["/admin/users", I("Users", "Add people, give them roles and decide where in the organisation each role applies.", ["Add a user with a role and scope", "Reset a password, deactivate or reactivate", "Open the Role library to choose well"], "Administrators.", "You can only grant roles at or below your own level.")],
  ["/admin/access-reviews", I("Access reviews", "A periodic check that people still need the access they hold.", ["Start a review", "Confirm or remove each person's access", "Keep the record for audit"], "Administrators.")],
  ["/admin/org", I("Organisation structure", "Your company as countries, regions, sites and departments.", ["Add and rename units", "Move a unit within its country", "See who is responsible for each"], "Administrators. Countries are created by the System Admin.")],
  ["/admin/countries", I("Countries and regional settings", "Currency, date format, language and time zone for each country, plus category overlays.", ["Change regional settings", "Add country-specific fields and obligations", "See assets per country"], "Administrators. New countries are added by the System Admin.")],
  ["/admin/assistant", I("CATS Assistant settings", "Refresh the assistant and add your own language-model key.", ["Refresh now", "Paste your API key and test it", "Remove the key at any time"], "Global Admins only")],
  ["/admin/currency", I("Exchange rates", "The rates behind the currency box in the top bar.", ["Type units per 1 US dollar", "Save rates", "Add a currency by its code"], "Global Admins only")],
  ["/admin/ops", I("Operations settings", "Settings that shape day-to-day working, such as business hours and escalation.", ["Set working days and hours", "Choose who is told when something is missed", "Review defaults"], "Administrators.")],
  ["/admin/categories", I("Categories", "The kinds of asset you track, with their fields and the documents each one needs.", ["Create or change a category", "Mark obligations as mandatory and which one drives expiry", "Keep the register consistent"], "Global Admin.")],
  ["/admin/alerts", I("Alert rules", "How early people are warned and when alerts escalate.", ["Set warning days before expiry", "Choose who is told", "Set escalation timing"], "Global Admin.")],
  ["/admin/integrations", I("Integrations", "Connections to other systems: single sign-on, API keys, webhooks and the Oracle Fusion connector.", ["Create API keys", "Add webhooks", "Map and run the Fusion connector"], "Global Admin.")],
  ["/admin/platform", I("Platform", "Security, retention and backup settings for your environment.", ["Set password and session rules", "Choose how long records are kept", "Check backups and system health"], "Global Admin.")],
  ["/admin/branding", I("Branding", "The logo, favicon, colour and name that people in this company see after signing in.", ["Upload a logo and favicon", "Choose a theme colour", "Set an application name, which is optional"], "System Admin only, working inside a client.", "Before sign-in, everyone sees the RootsDX identity.")],
  ["/admin/industry", I("Install packs", "Ready-made sets of asset categories for a sector, such as Oil and gas or FMCG.", ["Review what a pack adds", "Install it once for this client", "Categories you already have are left untouched"], "System Admin only, working inside a client.")],
  ["/assistant", I("CATS Assistant", "Ask questions in plain words about how to do things and about live figures in your area.", ["Ask how to register an asset or approve a request", "Ask what is overdue or expiring", "Browse the topics your role can open"], "Everyone, when the System Admin has switched the assistant on for your company.", "It only answers about the areas your role covers.")],
  ["/system", I("System console", "Every client on the platform, with their countries, people and assistant setting.", ["Create clients and their first Global Admin", "Add countries to a client", "Switch the CATS Assistant on or off per client", "Enter a client to support or configure it"], "System Admin only.")],
  ["/security", I("Security", "Your password, two-step sign-in and active sessions.", ["Change your password", "Set up an authenticator app", "Sign out other devices"], "Everyone.")],
  ["/me/notifications", I("My notifications", "Choose how you are told about alerts.", ["Pick email and in-app channels", "Set quiet hours", "Mute categories"], "Everyone.")],
  ["/", I("Dashboard", "Your starting point: what needs attention today and how compliant your assets are.", ["See compliance posture and what is overdue", "Jump to anything that needs action", "See the sector lens for your kind of business"], "Everyone.")],
];
export const infoFor = (path: string): Info => (INFO.filter(([p]) => (p === "/" ? path === "/" : path === p || path.startsWith(p.endsWith("/") ? p : p + "/") || (p === "/assets/" && path.startsWith("/assets/")))).sort((a, b) => b[0].length - a[0].length)[0]?.[1]) ?? INFO[INFO.length - 1][1];
