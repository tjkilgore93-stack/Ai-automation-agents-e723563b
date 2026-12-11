(() => {
  let adminToken = "";
  const statusElement = document.querySelector("#inbox-status");
  const connectForm = document.querySelector("#connect-form");
  const tokenInput = document.querySelector("#admin-token");
  const dashboard = document.querySelector("#dashboard");
  const leadsList = document.querySelector("#leads-list");
  const refreshButton = document.querySelector("#refresh-leads");
  const lockButton = document.querySelector("#lock-inbox");
  const statusValues = ["new", "contacted", "qualified", "booked", "won", "lost"];

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }

  function currency(cents) {
    const amount = Number.isSafeInteger(cents) ? cents / 100 : 0;
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(amount);
  }

  function field(parent, label, value) {
    const wrapper = element("div", "lead-field");
    wrapper.append(element("small", "", label));
    wrapper.append(element("p", "", value || "—"));
    parent.append(wrapper);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: {
        "Authorization": "Bearer " + adminToken,
        ...(options.headers || {})
      },
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The request could not be completed.");
    return data;
  }

  function renderActivity(parent, activity) {
    if (!Array.isArray(activity) || activity.length === 0) return;
    const section = element("div", "lead-activity");
    section.append(element("strong", "", "Recent activity"));
    activity.slice(-5).reverse().forEach((item) => {
      const date = item.at ? new Date(item.at).toLocaleString() : "Time unavailable";
      let message = item.type === "note"
        ? "Note: " + (item.text || "")
        : item.type === "status"
          ? "Status: " + (item.from || "—") + " → " + (item.to || "—")
          : item.type === "quote"
            ? "Quote updated: " + currency(item.valueCents)
            : item.type === "cash"
              ? "Settled cash updated: " + currency(item.valueCents)
              : "Record updated";
      section.append(element("p", "", date + " · " + message));
    });
    parent.append(section);
  }

  function renderLead(lead) {
    const profile = lead.businessProfile || {};
    const qualification = lead.qualification || {};
    const card = element("article", "lead-card");
    const head = element("div", "lead-head");
    const identity = element("div");
    identity.append(element("h2", "", profile.businessName || "Business not provided"));
    identity.append(element("div", "lead-meta", [profile.contactName, lead.email, profile.phone].filter(Boolean).join(" · ")));
    head.append(identity);
    const score = element("div", "lead-score", "Score " + (Number.isFinite(qualification.score) ? qualification.score : "—") + "/100");
    head.append(score);
    card.append(head);

    const details = element("div", "lead-grid");
    field(details, "Service area", profile.serviceArea);
    field(details, "Timeline", profile.timeline);
    field(details, "Role", profile.role);
    field(details, "Next step requested", profile.requestedNextStep);
    field(details, "Problem", profile.problem);
    field(details, "Desired outcome", profile.desiredOutcome);
    field(details, "Qualification route", qualification.route);
    field(details, "Lead source", lead.source);
    card.append(details);

    const controls = element("form", "lead-controls");
    const statusLabel = element("label", "", "Pipeline status");
    const statusSelect = element("select");
    statusValues.forEach((value) => {
      const option = element("option", "", value.charAt(0).toUpperCase() + value.slice(1));
      option.value = value;
      statusSelect.append(option);
    });
    statusSelect.value = statusValues.includes(lead.status) ? lead.status : "new";
    statusLabel.append(statusSelect);
    controls.append(statusLabel);

    const quoteLabel = element("label", "", "Quoted value · USD");
    const quoteInput = element("input");
    quoteInput.type = "number";
    quoteInput.min = "0";
    quoteInput.step = "0.01";
    quoteInput.inputMode = "decimal";
    quoteInput.value = lead.quoteValueCents === null ? "" : (lead.quoteValueCents / 100).toFixed(2);
    quoteLabel.append(quoteInput);
    controls.append(quoteLabel);

    const cashLabel = element("label", "", "Cash collected · settled USD");
    const cashInput = element("input");
    cashInput.type = "number";
    cashInput.min = "0";
    cashInput.step = "0.01";
    cashInput.inputMode = "decimal";
    cashInput.value = ((lead.cashCollectedCents || 0) / 100).toFixed(2);
    cashLabel.append(cashInput);
    controls.append(cashLabel);

    const noteLabel = element("label", "", "Add internal note");
    const noteInput = element("textarea");
    noteInput.maxLength = 1000;
    noteInput.placeholder = "Next action, call outcome, blocker, or customer context";
    noteLabel.append(noteInput);
    controls.append(noteLabel);

    const actions = element("div", "lead-actions");
    const saveButton = element("button", "hf-button hf-button-primary", "Save lead");
    saveButton.type = "submit";
    actions.append(saveButton);
    controls.append(actions);

    controls.addEventListener("submit", async (event) => {
      event.preventDefault();
      const quoteValueCents = quoteInput.value.trim() === "" ? null : Math.round(Number(quoteInput.value) * 100);
      const cashCollectedCents = Math.round(Number(cashInput.value) * 100);
      if ((quoteValueCents !== null && (!Number.isSafeInteger(quoteValueCents) || quoteValueCents < 0))
        || !Number.isSafeInteger(cashCollectedCents) || cashCollectedCents < 0) {
        statusElement.textContent = "Enter valid non-negative USD amounts.";
        return;
      }
      saveButton.disabled = true;
      statusElement.textContent = "Saving lead…";
      try {
        await api("/api/admin/leads/" + encodeURIComponent(lead.email), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: statusSelect.value,
            quoteValueCents,
            cashCollectedCents,
            note: noteInput.value.trim()
          })
        });
        statusElement.textContent = "Lead saved.";
        await loadLeads();
      } catch (error) {
        statusElement.textContent = error.message;
        saveButton.disabled = false;
      }
    });
    card.append(controls);
    renderActivity(card, lead.activity);
    return card;
  }

  async function loadLeads() {
    statusElement.textContent = "Loading leads…";
    try {
      const data = await api("/api/admin/leads");
      const leads = Array.isArray(data.leads) ? data.leads : [];
      leadsList.replaceChildren();
      let open = 0;
      let quoted = 0;
      let cash = 0;
      leads.forEach((lead) => {
        if (!["won", "lost"].includes(lead.status)) open += 1;
        if (Number.isSafeInteger(lead.quoteValueCents)) quoted += lead.quoteValueCents;
        if (Number.isSafeInteger(lead.cashCollectedCents)) cash += lead.cashCollectedCents;
        leadsList.append(renderLead(lead));
      });
      document.querySelector("#metric-open").textContent = String(open);
      document.querySelector("#metric-quoted").textContent = currency(quoted);
      document.querySelector("#metric-cash").textContent = currency(cash);
      if (!leads.length) leadsList.append(element("div", "inbox-empty", "No audit requests yet. Share /hvac.html to start collecting qualified HVAC inquiries."));
      dashboard.hidden = false;
      lockButton.hidden = false;
      statusElement.textContent = leads.length + " lead(s) loaded.";

    } catch (error) {
      dashboard.hidden = true;
      lockButton.hidden = true;
      statusElement.textContent = error.message;
    }
  }

  connectForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    adminToken = tokenInput.value.trim();
    tokenInput.value = "";
    if (!adminToken) {
      statusElement.textContent = "Enter the founder access token.";
      return;
    }
    await loadLeads();
  });

  refreshButton.addEventListener("click", loadLeads);
  lockButton.addEventListener("click", () => {
    adminToken = "";
    tokenInput.value = "";
    leadsList.replaceChildren();
    dashboard.hidden = true;
    lockButton.hidden = true;
    statusElement.textContent = "Inbox locked. Enter the founder token to unlock it again.";
  });
})();