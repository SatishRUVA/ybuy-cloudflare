# Phase 14v-7 review

- Activity tabs replace the mode switch on the requested pages. Account has URL-backed desktop panes and phone navigation; phone verification, receipts, tax forms and blocking retain their existing behavior. Tax forms require a payout account.
- Help uses configured support hours, the assistant, safety card and a two-column case/form layout. Notifications use divided rows and unread dots. Messages now match the prototype's search, thumbnail and empty-state treatment.
- Captures: `.logs/parity/v7/`, prototype and app at 375 and 1280. Prototype data is populated; the app capture has an empty inbox, so an open conversation was not visually compared.
- Differences: account retains real profile fields and omits unsupported sections; help retains disputes and FAQs rather than a request list, and uses the existing free-text form. Notifications retain preferences and individual read controls. Presence history and typed support-request details are recorded in [API gaps](./api-gaps.md). Footer and fixture data differ.
- Build, types and quiet lint passed. Account and help-assistant unit files passed. E2E: receipt 3, help-assistant 2, notifications 3, messaging 4, owner-earnings 4, renter-dashboard 6 passed (updated mode-switch case rerun). No separate account spec exists.
- Additional safety spec: updated safety navigation passed; three other cases failed on search, booking-review and home content expectations. Class lint reported 83 findings, including one new arbitrary grid class subsequently removed; the previous review recorded 82. Full unit suite skipped as requested.
- UI checklist: receipt phone flow checked at 375 with reduced motion; remaining touch targets, motion and keyboard behavior not comprehensively audited. No dependency added.
