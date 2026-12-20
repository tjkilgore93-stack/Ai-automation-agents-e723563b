# Mate paper search: V14 review candidate

- Open Mate → Follow-up draft → Evidence → Find research papers. Paste an HTTPS Europe PMC article or arXiv abstract URL from your own research or Proto. Import remains local to the form.
- Built-in Europe PMC search is disabled by default. It requires explicit PAPER_SEARCH_ENABLED=true; do not enable until the isolated hosted acceptance check. If enabled, only the separately entered public search terms are sent. Never enter client details, names or private draft text.
- Read the source, add a supporting passage and make your own assessment. Selecting a different source clears the previous passage and verdict, not the claim or draft. Selecting a source does not save, approve or send a message.
- The hosted Proto connector requires separate sign-in and is not connected directly to this app.
- Local functional checks passed with Node 22; Node 24 CI is the next verification gate. Tests mock the external API. Live upstream availability is unverified.
- No new dependencies, migrations, API keys or production changes.
