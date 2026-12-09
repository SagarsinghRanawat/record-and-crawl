/**
 * A page with a survey pop-up that shows on some visits only, like the survey invite sec.gov shows now and then.
 * `/survey-notices?survey=1` shows it (a moment after the page loads); without the parameter it does not appear.
 * The pop-up is a standard dialog (role="dialog", aria-modal) with a "Close dialog" button.
 */
export const SURVEY_NOTICES = ["Annual report published", "Board meeting announced", "Dividend declared"];

export function surveyPage(showSurvey: boolean): string {
  const survey = showSurvey
    ? `<script>setTimeout(() => {
  const d = document.createElement("div");
  d.id = "survey";
  d.setAttribute("role", "dialog");
  d.setAttribute("aria-modal", "true");
  d.setAttribute("aria-labelledby", "survey-heading");
  d.innerHTML = '<h2 id="survey-heading">Tell us about your visit</h2><button type="button" aria-label="Close dialog" id="survey-close">×</button>';
  d.querySelector("button").addEventListener("click", () => d.remove());
  document.body.append(d);
}, 300);</script>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Notices with a survey</title>
<style>body { font-family: system-ui, sans-serif; margin: 2rem; max-width: 40rem; }
#survey { position: fixed; inset: 20% 25% auto; background: #fff; border: 1px solid #999; padding: 1rem; box-shadow: 0 4px 20px #0004; }
#survey-close { position: absolute; top: .3rem; right: .5rem; }</style></head>
<body><h1>Company notices</h1>
<ul id="notices">${SURVEY_NOTICES.map((n) => `<li class="notice">${n}</li>`).join("")}</ul>
${survey}
</body></html>`;
}
