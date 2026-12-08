# ADR 0002: Custom field keys, with filings as a preset

Status: accepted, 2026-12-08

## Context

Fields were a fixed filings vocabulary (`title`, `filing_date`, `document_url`, `filing_id`, … plus `extra_info.<key>`),
and every flow had to mark and download `document_url`. Users want to record any site, not only filing lists, and name
the values themselves. Some pages are not lists at all (a notice, an article).

## Decision

- **Two field schemas.** `target.schema` is `custom` or `filings`.
  - `custom`: any snake_case key (`^[a-z][a-z0-9_]{0,63}$`), typed by the user while marking; the recorder suggests one
    from the table header, label or nearby heading. Runtime column names (`country`, `source_name`, `run_id`, …) are
    reserved. Nothing is required.
  - `filings`: the existing vocabulary and rules (`document_url` required). It stays a preset for filing sources and
    the tutorial. Flows and bundles without `schema` are `filings`, so existing recordings keep working.
- **File links are optional.** In `custom`, a field marked "download this link as a file" becomes a `url` field with a
  `download` step. In `filings`, `document_url` stays the downloaded file.
- **Dedupe key is optional in `custom`.** Without one, a record is identified by a hash of all its values
  (`recordKey` in the executor). The golden check then matches each marked example to the replayed record that agrees
  with it on the most fields.
- **Pages that are not lists** give one record per page: fields marked without a list mark (already supported).
- Not now: one field taking all matches as an array, and following links into detail pages (Phase 4 territory).

## Consequences

- Storage (Phase 5) cannot rely on fixed filings columns for `custom` flows: records are stored as JSON per flow, with
  the filings columns only for `filings` flows.
- The recorder's Save form shows a key text box (`custom`) or the filings field list (`filings`).
- The CLI `record` command and the web form choose the schema; the library default is `custom`.
