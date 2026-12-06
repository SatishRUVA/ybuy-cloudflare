# Help assistant foundation review

## Built
- Added a timezone-aware support-hours helper, including local holidays and exclusive closing times.

## Test files
- `pnpm q:unit:file src\lib\help\support-hours.test.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions
- Support hours are supplied as a weekly schedule, timezone and local holiday dates; platform configuration and the assistant now consume them.
- Same-day opening and closing times are required. Invalid times and overnight intervals are rejected.

## Integration
- Completed configuration passthrough, the assistant, verified-phone callback API, capacity-safe scheduling, staff actions, audited reads and no-answer email.
- Initial support phone is null; set a valid NANP E.164 number via Super Admin before enabling calling. Maintain observed US federal holidays annually.
- Configurable defaults are weekdays 9-5 America/Chicago, two-hour windows over two business days, and four slots per window.
- See [Help assistant review](./phase-help-assistant-review.md) for staged validation results and remaining final-suite validation.
