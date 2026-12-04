# Graph Report - supabase  (2026-12-03)

## Corpus Check
- 137 files · ~191,660 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 1 file(s) not represented in the graph (top: (none) 1)

## Summary
- 348 nodes · 915 edges · 22 communities (21 shown, 1 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 1 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Cancellation Controls
- Booking Handoffs
- Damage Claims
- Auctions and Pricing
- Disputes and Earnings
- Listing Wizard
- Search Services
- Listing Rules
- Listing Access Controls
- Connect Payments
- Payment Processing
- Admin Foundations
- Booking APIs
- Configuration Engine
- Listing Detail Pricing
- Dashboard Data
- Admin Money
- Support Inbox
- Admin Modules
- Customer Profiles
- Listing RLS
- ZIP Gazetteer

## God Nodes (most connected - your core abstractions)
1. `book()` - 48 edges
2. `Db` - 46 edges
3. `buildSnapshot()` - 45 edges
4. `openDb()` - 44 edges
5. `confirm()` - 41 edges
6. `RENTER` - 32 edges
7. `OWNER` - 27 edges
8. `OTHER` - 19 edges
9. `LISTING` - 15 edges
10. `returnedBooking()` - 12 edges

## Surprising Connections (you probably didn't know these)
- `dispute()` --calls--> `service()`  [EXTRACTED]
  tests/disputes.test.ts → tests/helpers/charges-db.ts
- `failedTransfer()` --calls--> `book()`  [EXTRACTED]
  tests/admin-money.test.ts → tests/helpers/handoff-db.ts
- `failedTransfer()` --calls--> `confirm()`  [EXTRACTED]
  tests/admin-money.test.ts → tests/helpers/handoff-db.ts
- `respond()` --calls--> `asParty()`  [EXTRACTED]
  tests/damage-claims.test.ts → tests/helpers/charges-db.ts
- `damage()` --calls--> `charges()`  [EXTRACTED]
  tests/damage-claims.test.ts → tests/helpers/charges-db.ts

## Import Cycles
- None detected.

## Communities (22 total, 1 thin omitted)

### Community 0 - "Cancellation Controls"
Cohesion: 0.08
Nodes (24): Terms, Terms, asStaff(), nowSec(), asUser(), nowSec(), AMOUNTS, buildSnapshot() (+16 more)

### Community 1 - "Booking Handoffs"
Cohesion: 0.09
Nodes (30): paid(), extrasBooking(), inProgress(), returnNow(), readyBooking(), authorizeHold(), book(), confirm() (+22 more)

### Community 2 - "Damage Claims"
Cohesion: 0.16
Nodes (22): damage(), respond(), unprotected, accept(), asParty(), captureHold(), charges(), claimRow() (+14 more)

### Community 3 - "Auctions and Pricing"
Cohesion: 0.19
Nodes (23): d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_quote_engine_computequote, d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_quote_engine_quoteamounts, ext_src_lib_quote_engine_ts, as(), auction(), bid(), BidResult, closeJob() (+15 more)

### Community 4 - "Disputes and Earnings"
Cohesion: 0.19
Nodes (10): dispute(), Rows, Summary, Db, claim(), completedBooking(), deduction(), item() (+2 more)

### Community 5 - "Listing Wizard"
Cohesion: 0.21
Nodes (14): as(), basics(), bidding(), booking(), day(), draft(), handoff(), lit() (+6 more)

### Community 6 - "Search Services"
Cohesion: 0.16
Nodes (13): d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_search_filters_searchfilters, d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_search_service_getsearchoptions, d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_search_service_rpcclient, d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_search_service_searchlistings, ext_src_lib_search_filters_ts, ext_src_lib_search_service_ts, client(), ids (+5 more)

### Community 7 - "Listing Rules"
Cohesion: 0.23
Nodes (9): AMOUNTS, as(), book(), lit(), PG_ARRAY_ARGS, published(), root, rpc() (+1 more)

### Community 8 - "Listing Access Controls"
Cohesion: 0.20
Nodes (6): ref_node_fs, ref_node_path, root, asSuperuser(), createUser(), root

### Community 9 - "Connect Payments"
Cohesion: 0.40
Nodes (8): as(), bid(), bookAsService(), code(), one(), root, sql(), Update

### Community 10 - "Payment Processing"
Cohesion: 0.38
Nodes (9): AMOUNTS, as(), book(), Ev, event(), one(), recordSession(), root (+1 more)

### Community 11 - "Admin Foundations"
Cohesion: 0.28
Nodes (5): asRoot(), asStaff(), auditCount(), nowSec(), StaffOptions

### Community 12 - "Booking APIs"
Cohesion: 0.31
Nodes (7): AMOUNTS, as(), book(), BookArgs, deliver(), root, seedBooking()

### Community 13 - "Configuration Engine"
Cohesion: 0.31
Nodes (6): asStaff(), nowSec(), rpc(), scalar(), StaffOptions, versions()

### Community 14 - "Listing Detail Pricing"
Cohesion: 0.29
Nodes (7): d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_listing_detail_listingdetailschema, d_gigs_workspace_stitch_ybuy_peer_rental_marketplace_src_lib_quote_schema_quoteinputsschema, ext_src_lib_listing_detail_ts, ext_src_lib_quote_schema_ts, one(), quoteInputs(), root

### Community 15 - "Dashboard Data"
Cohesion: 0.25
Nodes (3): ref_electric_sql_pglite, Page, root

### Community 16 - "Admin Money"
Cohesion: 0.29
Nodes (4): asStaff(), failedTransfer(), nowSec(), StaffOptions

### Community 17 - "Support Inbox"
Cohesion: 0.29
Nodes (4): asStaff(), nowSec(), seedReportedReview(), StaffOptions

### Community 18 - "Admin Modules"
Cohesion: 0.33
Nodes (3): asStaff(), nowSec(), StaffOptions

### Community 19 - "Customer Profiles"
Cohesion: 0.33
Nodes (4): asStaff(), nowSec(), Overview, StaffOptions

### Community 20 - "Listing RLS"
Cohesion: 0.38
Nodes (5): as(), asSuperuser(), ready(), Role, root

## Knowledge Gaps
- **44 isolated node(s):** `StaffOptions`, `StaffOptions`, `StaffOptions`, `root`, `BidResult` (+39 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 128 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `book()` connect `Booking Handoffs` to `Cancellation Controls`, `Damage Claims`, `Disputes and Earnings`, `Admin Money`, `Support Inbox`, `Admin Modules`, `Customer Profiles`?**
  _High betweenness centrality (0.047) - this node is a cross-community bridge._
- **Why does `Db` connect `Disputes and Earnings` to `Cancellation Controls`, `Booking Handoffs`, `Damage Claims`, `Admin Foundations`, `Configuration Engine`, `Admin Money`, `Support Inbox`, `Admin Modules`, `Customer Profiles`?**
  _High betweenness centrality (0.044) - this node is a cross-community bridge._
- **Why does `buildSnapshot()` connect `Cancellation Controls` to `Booking Handoffs`, `Damage Claims`, `Disputes and Earnings`, `Admin Foundations`, `Configuration Engine`, `Admin Money`, `Support Inbox`, `Admin Modules`, `Customer Profiles`?**
  _High betweenness centrality (0.042) - this node is a cross-community bridge._
- **What connects `StaffOptions`, `StaffOptions`, `StaffOptions` to the rest of the system?**
  _44 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Cancellation Controls` be split into smaller, more focused modules?**
  _Cohesion score 0.07570621468926554 - nodes in this community are weakly interconnected._
- **Should `Booking Handoffs` be split into smaller, more focused modules?**
  _Cohesion score 0.09019607843137255 - nodes in this community are weakly interconnected._