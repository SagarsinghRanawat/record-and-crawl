import { readFileSync } from "node:fs";
import { importFromRecorder } from "./adapter.js";
import type { Flow } from "./flow.js";

export const recording: unknown = JSON.parse(readFileSync(new URL("../fixtures/devtools-recording.json", import.meta.url), "utf8"));

/** The filings flow from the design: tile → list → forEach item → extract + download, paginated; plus an API flow step. */
export function filingsFlow(): Flow {
  const imported = importFromRecorder(recording, { flowId: "example-filings" });
  const click = imported.steps[3]!;
  Object.assign(click, {
    id: "open-filings",
    mode: "browser",
    fingerprint: { tag: "a", text: "Company filings", attributes: { "data-testid": "filings-tile" }, nearLabel: "Markets" },
  });
  imported.steps.push({
    type: "paginate",
    id: "pages",
    strategy: "nextButton",
    selectors: [["aria/Next page"], ["a.next"]],
    maxPages: 50,
    steps: [
      {
        type: "forEach",
        id: "each-filing",
        itemSelectors: [["ul.filings-list > li"]],
        as: "item",
        steps: [
          {
            type: "extract",
            scope: "item",
            fields: [
              { field: "title", selectors: [["a.title"], ["text/"]] },
              { field: "filing_date", selectors: [["time"]], attribute: "datetime" },
              { field: "extra_info.category", selectors: [[".badge"]] },
              { field: "document_url", selectors: [["a[href$='.pdf']"]], attribute: "href" },
            ],
          },
          { type: "download", urlFrom: "item.document_url", field: "document_url", mode: "http" },
        ],
      },
    ],
  });
  imported.steps.push({
    type: "httpRequest",
    id: "api",
    mode: "http",
    method: "GET",
    url: "https://example.test/api/filings?page={page}",
    itemsPath: "$.data[*]",
    mapping: { title: "$.name", filing_date: "$.date", document_url: "$.file.url" },
    pagination: { param: "page", start: 1, step: 1, stopWhenEmpty: true },
  });
  return imported;
}
