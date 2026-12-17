const THREAD_STORAGE_KEY = "travel_thread_id";
const SAVED_TRIP_STORAGE_KEY = "tripmate_saved_trip";

let currentThreadId = localStorage.getItem(THREAD_STORAGE_KEY) || null;
let currentTripData = null;
let currentUserQuery = "";
let latestAnswerMarkdown = "";
let waitingForApproval = false;
let toastTimeout = null;
let shouldFollowChat = true;
let manualScrollActive = false;
let manualScrollTimeout = null;
let liveProgressData = {};

const AGENT_LABELS = {
  flight_agent: "Flights specialist",
  hotel_agent: "Stays specialist",
  weather_agent: "Weather specialist",
  budget_agent: "Budget specialist",
  itinerary_agent: "Itinerary specialist"
};

const CATEGORY_TARGETS = {
  stays: "hotelCard",
  flights: "flightCard",
  weather: "weatherCard",
  budget: "budgetCard",
  trips: "finalPlanCard"
};

const TRACE_STEPS = [
  { key: "guardrail", label: "Guardrail check", icon: "icon-spark" },
  { key: "supervisor", label: "Supervisor planning", icon: "icon-compass" },
  { key: "flight_agent", label: "Flight agent", icon: "icon-plane" },
  { key: "hotel_agent", label: "Hotel agent", icon: "icon-bed" },
  { key: "weather_agent", label: "Weather agent", icon: "icon-sun" },
  { key: "budget_agent", label: "Budget agent", icon: "icon-wallet" },
  { key: "itinerary_agent", label: "Itinerary agent", icon: "icon-bag" },
  { key: "human_approval", label: "Human approval (HITL)", icon: "icon-chat" },
  { key: "final_agent", label: "Final response", icon: "icon-spark" }
];

function byId(id) {
  return document.getElementById(id);
}

function isChatNearBottom() {
  const scroller = byId("mainWorkspace");
  return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 96;
}

function scrollChatToBottom(force = false) {
  if (!force && !shouldFollowChat) return;

  const scroller = byId("mainWorkspace");
  scroller.scrollTop = scroller.scrollHeight;
}

function noteManualChatScroll() {
  manualScrollActive = true;
  window.clearTimeout(manualScrollTimeout);
  manualScrollTimeout = window.setTimeout(() => {
    manualScrollActive = false;
  }, 220);
}

function setActiveView(view, updateLocation = true) {
  const isChatView = view === "chat";
  byId("landingView").classList.toggle("hidden", isChatView);
  byId("chatView").classList.toggle("hidden", !isChatView);

  const desiredHash = isChatView ? "#chat" : "";
  if (updateLocation && window.location.hash !== desiredHash) {
    const url = `${window.location.pathname}${window.location.search}${desiredHash}`;
    window.history.pushState({ view }, "", url);
  }

  if (isChatView) {
    showChatWorkspace();
    window.setTimeout(() => byId("userInput").focus({ preventScroll: true }), 120);
  } else {
    closeSidebar();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function setPrompt(text) {
  const input = byId("userInput");
  input.value = text;
  input.focus();
  resizePrompt();
}

function resizePrompt() {
  const input = byId("userInput");
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 155)}px`;
}

function setLoading(isLoading, mode = "draft") {
  byId("sendBtn").disabled = isLoading;
  byId("approveBtn").disabled = isLoading;
  byId("reviseBtn").disabled = isLoading;
  byId("btnText").classList.toggle("hidden", isLoading);
  byId("btnLoader").classList.toggle("hidden", !isLoading);
  byId("sendBtn").setAttribute("aria-label", isLoading ? "Planning your trip" : "Send travel request");
  byId("sendBtn").dataset.mode = mode;
}

function showError(message) {
  const errorBox = byId("errorBox");
  errorBox.textContent = message || "Something went wrong. Please try again.";
  errorBox.classList.remove("hidden");
  scrollChatToBottom();
}

function hideError() {
  const errorBox = byId("errorBox");
  errorBox.classList.add("hidden");
  errorBox.textContent = "";
}

function showToast(message) {
  const toast = byId("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => toast.classList.add("hidden"), 2400);
}

function normalizeMarkdown(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(normalizeMarkdown).filter(Boolean).join("\n\n");
  }
  if (typeof value === "object") {
    for (const key of ["markdown", "text", "content", "answer", "itinerary", "output", "result"]) {
      if (key in value) {
        const text = normalizeMarkdown(value[key]);
        if (text) return text;
      }
    }

    return Object.entries(value)
      .filter(([key]) => key !== "type")
      .map(([key, item]) => {
        const text = normalizeMarkdown(item);
        return text ? `**${key}:**\n\n${text}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
  }
  return String(value);
}

function renderMarkdown(element, value) {
  const markdown = normalizeMarkdown(value);
  if (typeof marked !== "undefined") {
    element.innerHTML = marked.parse(markdown);
  } else {
    element.textContent = markdown;
  }
}

async function* readEventStream(response) {
  if (!response.body) {
    throw new Error("The server did not provide a streaming response.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      buffer = buffer.replace(/\r\n/g, "\n");

      let separator = buffer.indexOf("\n\n");
      while (separator !== -1) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const event = parseEventBlock(block);
        if (event) yield event;
        separator = buffer.indexOf("\n\n");
      }

      if (done) break;
    }

    if (buffer.trim()) {
      const event = parseEventBlock(buffer);
      if (event) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseEventBlock(block) {
  let eventName = "message";
  const dataLines = [];

  block.split("\n").forEach((line) => {
    if (line.startsWith(":")) return;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
  });

  if (!dataLines.length) return null;
  return { event: eventName, data: JSON.parse(dataLines.join("\n")) };
}

async function requestEventStream(url, body, onProgress) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    let error = "TripMate could not complete this request.";
    try {
      const payload = await response.json();
      error = payload.error || error;
    } catch {
      error = `Request failed with status ${response.status}.`;
    }
    throw new Error(error);
  }

  let result = null;
  for await (const event of readEventStream(response)) {
    if (event.event === "progress") {
      onProgress(event.data);
    } else if (event.event === "result") {
      result = event.data;
    } else if (event.event === "error") {
      throw new Error(event.data.error || "TripMate could not complete this request.");
    }
  }

  if (!result) {
    throw new Error("The travel workflow ended without returning a result.");
  }
  return result;
}

function formatValue(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(", ");
  if (value && typeof value === "object") return Object.values(value).filter(Boolean).join(", ");
  return String(value || "").trim();
}

function makeTraceStep(step, status, detail = "") {
  const labels = {
    running: "Running…",
    queued: "Queued",
    done: "Done ✓",
    skipped: "Skipped",
    blocked: "Blocked",
    review: "Needs review",
    approved: "Approved",
    revised: "Changes requested",
    failed: "Failed"
  };
  const item = document.createElement("li");
  item.className = `trace-step ${status}`;
  item.dataset.traceStep = step.key || step.label;

  const icon = document.createElement("span");
  icon.className = "trace-step-icon";
  if (status === "running") {
    const spinner = document.createElement("span");
    spinner.className = "trace-spinner";
    icon.appendChild(spinner);
  } else {
    const image = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    image.classList.add("icon");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#${step.icon}`);
    image.appendChild(use);
    icon.appendChild(image);
  }

  const text = document.createElement("span");
  text.className = "trace-step-text";
  const title = document.createElement("strong");
  title.textContent = step.label;
  text.appendChild(title);
  if (detail) {
    const note = document.createElement("small");
    note.textContent = detail;
    text.appendChild(note);
  }

  const badge = document.createElement("span");
  badge.className = "trace-step-status";
  badge.textContent = labels[status] || status;
  item.append(icon, text, badge);
  return item;
}

function showExecutionTracePending() {
  shouldFollowChat = true;
  byId("welcomeSection").classList.add("hidden");
  byId("resultSection").classList.remove("hidden");
  byId("resultsContent").classList.add("hidden");

  const trace = byId("executionTrace");
  trace.classList.remove("hidden");
  trace.open = true;
  byId("traceSubtitle").textContent = "The travel workflow is running";
  byId("traceStatus").className = "trace-status running";
  byId("traceStatus").textContent = "Running…";
  byId("traceContext").classList.add("hidden");
  liveProgressData = {};

  const steps = byId("executionSteps");
  steps.replaceChildren();
  TRACE_STEPS.forEach((step, index) => {
    steps.appendChild(makeTraceStep(step, index === 0 ? "running" : "queued"));
  });
  scrollChatToBottom(true);
}

function setTraceStatus(status, subtitle, label) {
  byId("traceSubtitle").textContent = subtitle;
  byId("traceStatus").className = `trace-status ${status}`;
  byId("traceStatus").textContent = label;
}

function updateTraceStep(key, status, detail = "") {
  const step = TRACE_STEPS.find((item) => item.key === key);
  if (!step) return;

  const steps = byId("executionSteps");
  const existing = Array.from(steps.children)
    .find((item) => item.dataset.traceStep === key);
  const updated = makeTraceStep(step, status, detail);
  if (existing) {
    existing.replaceWith(updated);
  } else {
    steps.appendChild(updated);
  }
  scrollChatToBottom();
}

function renderTraceContext(data) {
  const reasoning = byId("traceReasoning");
  reasoning.textContent = data.supervisor_reasoning || "";
  const constraints = byId("traceConstraints");
  constraints.replaceChildren();
  const labels = {
    destination: "Destination",
    origin: "Origin",
    duration: "Duration",
    budget: "Budget"
  };
  Object.entries(labels).forEach(([key, label]) => {
    const value = formatValue(data.trip_constraints && data.trip_constraints[key]);
    if (!value) return;
    const chip = document.createElement("span");
    chip.className = "meta-chip";
    const heading = document.createElement("strong");
    heading.textContent = `${label}:`;
    chip.append(heading, document.createTextNode(` ${value}`));
    constraints.appendChild(chip);
  });
  byId("traceContext").classList.toggle(
    "hidden",
    !reasoning.textContent && !constraints.childElementCount
  );
}

function handleProgressEvent(data) {
  if (!data || typeof data !== "object") return;
  const stage = data.stage;
  const agent = data.agent;

  if (data.type === "stage_started") {
    const step = stage === "guardrail" ? "guardrail" : "supervisor";
    const label = step === "guardrail" ? "Guardrail check" : "Supervisor planning";
    updateTraceStep(step, "running");
    setTraceStatus("running", `${label} is running`, "Running…");
  } else if (data.type === "stage_completed" && stage === "guardrail") {
    const blocked = data.allowed === false;
    liveProgressData.guardrail_allowed = !blocked;
    liveProgressData.guardrail_reason = data.reason || "";
    updateTraceStep("guardrail", blocked ? "blocked" : "done", blocked ? data.reason : "");
    if (blocked) {
      TRACE_STEPS.filter((step) => step.key !== "guardrail")
        .forEach((step) => updateTraceStep(step.key, "skipped"));
      setTraceStatus("blocked", "The guardrail blocked this request", "Blocked");
    }
  } else if (data.type === "stage_completed" && stage === "supervisor") {
    const selected = Array.isArray(data.selected_agents) ? data.selected_agents : [];
    const selectedSet = new Set(selected);
    liveProgressData = {
      ...liveProgressData,
      selected_agents: selected,
      trip_constraints: data.trip_constraints || {},
      supervisor_reasoning: data.supervisor_reasoning || ""
    };
    updateTraceStep(
      "supervisor",
      "done",
      selected.map((name) => AGENT_LABELS[name] || name).join(", ")
    );
    ["flight_agent", "hotel_agent", "weather_agent", "budget_agent", "itinerary_agent"]
      .forEach((key) => updateTraceStep(key, selectedSet.has(key) ? "queued" : "skipped"));
    updateTraceStep("human_approval", "queued");
    updateTraceStep("final_agent", "queued");
    renderTraceContext(liveProgressData);
    setTraceStatus("running", "Specialists are working on your trip", "Running…");
  } else if (data.type === "agent_started") {
    const label = TRACE_STEPS.find((step) => step.key === agent)?.label || agent;
    updateTraceStep(agent, "running");
    setTraceStatus("running", `${label} is running`, "Running…");
  } else if (data.type === "agent_completed") {
    const label = TRACE_STEPS.find((step) => step.key === agent)?.label || agent;
    updateTraceStep(agent, "done");
    setTraceStatus("running", `${label} completed`, "Running…");
  } else if (data.type === "agent_failed") {
    updateTraceStep(agent, "failed", data.error || "");
    setTraceStatus("failed", `${agent} failed`, "Failed");
  }
}

function showExecutionFailure(message, finalFailure = false, approved = false) {
  if (finalFailure && currentTripData) {
    showWorkflow(currentTripData, { failedFinal: true, reviewApproved: approved });
    return;
  }

  const trace = byId("executionTrace");
  trace.classList.remove("hidden");
  trace.open = true;
  byId("traceSubtitle").textContent = "The request did not complete";
  byId("traceStatus").className = "trace-status failed";
  byId("traceStatus").textContent = "Failed";
  byId("traceContext").classList.add("hidden");
  const steps = byId("executionSteps");
  steps.replaceChildren(
    makeTraceStep(
      { label: "Travel workflow", icon: "icon-spark" },
      "failed",
      message
    )
  );
  scrollChatToBottom();
}

function showWorkflow(data, options = {}) {
  const blocked = data.guardrail_allowed === false;
  const selected = new Set(data.selected_agents || []);
  const steps = byId("executionSteps");
  const trace = byId("executionTrace");
  steps.replaceChildren();
  trace.classList.remove("hidden");

  TRACE_STEPS.forEach((step) => {
    let status = "skipped";
    let detail = "";

    if (step.key === "guardrail") {
      status = blocked ? "blocked" : "done";
      detail = blocked ? (data.guardrail_reason || "") : "";
    } else if (step.key === "supervisor") {
      status = blocked ? "skipped" : "done";
      detail = blocked
        ? ""
        : [...selected].map((agent) => AGENT_LABELS[agent] || agent).join(", ");
    } else if (step.key === "human_approval") {
      if (blocked) {
        status = "skipped";
      } else if (options.pendingFinal || options.failedFinal) {
        status = options.reviewApproved ? "approved" : "revised";
      } else if (data.requires_approval) {
        status = "review";
      } else if (data.approved === true) {
        status = "approved";
      } else if (data.approved === false) {
        status = "revised";
      }
    } else if (step.key === "final_agent") {
      if (blocked) {
        status = "skipped";
      } else if (options.pendingFinal) {
        status = "running";
      } else if (options.failedFinal) {
        status = "failed";
      } else if (data.requires_approval) {
        status = "queued";
      } else {
        status = "done";
      }
    } else if (!blocked && selected.has(step.key)) {
      status = "done";
    }

    steps.appendChild(makeTraceStep(step, status, detail));
  });

  const traceStatus = byId("traceStatus");
  if (options.pendingFinal) {
    byId("traceSubtitle").textContent = "Applying your review";
    traceStatus.className = "trace-status running";
    traceStatus.textContent = "Running…";
  } else if (options.failedFinal) {
    byId("traceSubtitle").textContent = "The final response could not be completed";
    traceStatus.className = "trace-status failed";
    traceStatus.textContent = "Failed";
  } else if (blocked) {
    byId("traceSubtitle").textContent = "The guardrail blocked this request";
    traceStatus.className = "trace-status blocked";
    traceStatus.textContent = "Blocked";
  } else if (data.requires_approval) {
    byId("traceSubtitle").textContent = "Draft ready · your review is needed";
    traceStatus.className = "trace-status review";
    traceStatus.textContent = "Needs review";
  } else {
    byId("traceSubtitle").textContent = `Workflow complete · ${selected.size} specialist${selected.size === 1 ? "" : "s"} selected`;
    traceStatus.className = "trace-status done";
    traceStatus.textContent = "Complete";
  }

  renderTraceContext(data);
  scrollChatToBottom();
}

function renderSpecialistCard(cardId, contentId, value) {
  const card = byId(cardId);
  const content = byId(contentId);
  const markdown = normalizeMarkdown(value);
  if (!markdown) {
    card.classList.add("hidden");
    content.textContent = "";
    return;
  }
  renderMarkdown(content, markdown);
  card.classList.remove("hidden");
}

function showResults(data, isDraft = false) {
  currentTripData = data;
  latestAnswerMarkdown = normalizeMarkdown(data.answer) || normalizeMarkdown(data.itinerary);

  byId("welcomeSection").classList.add("hidden");
  byId("savedSection").classList.add("hidden");
  byId("resultSection").classList.remove("hidden");
  byId("resultsContent").classList.remove("hidden");
  byId("resultTitle").textContent = isDraft ? "Your draft itinerary" : "Your complete trip plan";
  byId("threadInfo").textContent = data.thread_id ? `Trip reference · ${data.thread_id}` : "";

  const finalPlanCard = byId("finalPlanCard");
  const planMarkdown = isDraft
    ? normalizeMarkdown(data.itinerary) || latestAnswerMarkdown
    : latestAnswerMarkdown;
  if (!planMarkdown) {
    finalPlanCard.classList.add("hidden");
  } else {
    byId("planCardTitle").textContent = isDraft ? "Draft itinerary" : "Final trip plan";
    renderMarkdown(byId("finalPlanContent"), planMarkdown);
    finalPlanCard.classList.remove("hidden");
  }

  renderSpecialistCard("flightCard", "flightResult", data.flight_results);
  renderSpecialistCard("hotelCard", "hotelResult", data.hotel_results);
  renderSpecialistCard("weatherCard", "weatherResult", data.weather_results);
  renderSpecialistCard("budgetCard", "budgetResult", data.budget_results);
  const hasResearch = [data.flight_results, data.hotel_results, data.weather_results, data.budget_results]
    .some((value) => Boolean(normalizeMarkdown(value)));
  byId("agentResearch").open = false;
  byId("agentResearch").classList.toggle("hidden", !hasResearch);
  scrollChatToBottom();
}

function showApproval(data) {
  waitingForApproval = true;
  byId("approvalRequest").textContent = data.approval_request ||
    "Review the draft and approve it, or tell us what you would like changed.";
  const preview = (normalizeMarkdown(data.itinerary) || normalizeMarkdown(data.answer))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_>#~-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  byId("approvalPreview").textContent = preview.length > 420
    ? `${preview.slice(0, 420).trimEnd()}…`
    : preview;
  byId("approvalSection").classList.remove("hidden");
  scrollChatToBottom();
}

function hideApproval() {
  waitingForApproval = false;
  byId("approvalSection").classList.add("hidden");
  byId("approvalFeedback").value = "";
}

async function sendMessage(messageOverride) {
  hideError();

  if (waitingForApproval) {
    showError("Please approve or request changes to the current draft before starting another trip.");
    return;
  }

  const input = byId("userInput");
  const message = (messageOverride || input.value).trim();
  if (!message) {
    showError("Tell TripMate where you want to go or what you need help planning.");
    input.focus();
    return;
  }

  input.value = message;
  resizePrompt();
  showChatWorkspace();
  byId("savedSection").classList.add("hidden");
  setLoading(true, "draft");
  showExecutionTracePending();

  try {
    const data = await requestEventStream(
      "/api/travel/stream",
      { message, thread_id: currentThreadId },
      handleProgressEvent
    );

    currentThreadId = data.thread_id || null;
    currentUserQuery = message;
    if (currentThreadId) localStorage.setItem(THREAD_STORAGE_KEY, currentThreadId);
    input.value = "";
    resizePrompt();
    showWorkflow(data);
    showResults(data, Boolean(data.requires_approval));

    if (data.requires_approval) {
      showApproval(data);
    } else {
      hideApproval();
    }

  } catch (error) {
    showExecutionFailure(error.message);
    showError(error.message);
  } finally {
    setLoading(false, "draft");
  }
}

async function submitApproval(approved) {
  hideError();

  if (!currentThreadId || !waitingForApproval) {
    showError("There is no draft waiting for review.");
    return;
  }

  const feedbackInput = byId("approvalFeedback");
  const feedback = feedbackInput.value.trim();
  if (!approved && !feedback) {
    showError("Add a note about what you would like changed.");
    feedbackInput.focus();
    return;
  }

  showWorkflow(currentTripData, { pendingFinal: true, reviewApproved: approved });
  setLoading(true, "approval");

  try {
    const data = await requestEventStream(
      "/api/travel/approve/stream",
      { thread_id: currentThreadId, approved, feedback },
      handleProgressEvent
    );

    currentThreadId = data.thread_id || currentThreadId;
    showWorkflow(data);
    showResults(data, Boolean(data.requires_approval));
    if (data.requires_approval) {
      showApproval(data);
    } else {
      hideApproval();
    }
  } catch (error) {
    showExecutionFailure(error.message, true, approved);
    showError(error.message);
  } finally {
    setLoading(false, "approval");
  }
}

function startNewTrip() {
  showChatWorkspace();
  currentThreadId = null;
  currentTripData = null;
  currentUserQuery = "";
  latestAnswerMarkdown = "";
  waitingForApproval = false;
  localStorage.removeItem(THREAD_STORAGE_KEY);
  byId("userInput").value = "";
  byId("approvalFeedback").value = "";
  resizePrompt();
  hideError();
  byId("resultSection").classList.add("hidden");
  byId("resultsContent").classList.add("hidden");
  byId("executionTrace").classList.add("hidden");
  byId("executionSteps").replaceChildren();
  byId("approvalSection").classList.add("hidden");
  byId("agentResearch").classList.add("hidden");
  byId("agentResearch").open = false;
  byId("savedSection").classList.add("hidden");
  byId("welcomeSection").classList.remove("hidden");
  document.querySelectorAll(".category-pill").forEach((pill) => pill.classList.remove("selected"));
  closeSidebar();
  shouldFollowChat = true;
  byId("mainWorkspace").scrollTo({ top: 0, behavior: "smooth" });
  inputFocusSoon();
}

function inputFocusSoon() {
  window.setTimeout(() => byId("userInput").focus(), 200);
}

function scrollToTarget(id) {
  const target = byId(id);
  if (
    target &&
    !target.classList.contains("hidden") &&
    target.getClientRects().length
  ) {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    return true;
  }
  return false;
}

function showSavedTrips() {
  const content = byId("savedContent");
  content.replaceChildren();
  const saved = localStorage.getItem(SAVED_TRIP_STORAGE_KEY);
  if (!saved) {
    const message = document.createElement("p");
    message.className = "saved-empty";
    message.textContent = "No saved trips yet. Save a plan after TripMate creates one.";
    content.appendChild(message);
  } else {
    try {
      const trip = JSON.parse(saved);
      const title = document.createElement("p");
      title.className = "saved-empty";
      title.textContent = trip.query || "Saved travel plan";
      const answer = document.createElement("div");
      answer.className = "markdown-content";
      renderMarkdown(
        answer,
        normalizeMarkdown(trip.answer) || normalizeMarkdown(trip.itinerary)
      );
      content.append(title, answer);
    } catch (error) {
      localStorage.removeItem(SAVED_TRIP_STORAGE_KEY);
      const message = document.createElement("p");
      message.className = "saved-empty";
      message.textContent = "That saved plan could not be opened. Save a new plan to replace it.";
      content.appendChild(message);
    }
  }
  byId("savedSection").classList.remove("hidden");
  byId("savedSection").scrollIntoView({ behavior: "smooth", block: "start" });
  scrollChatToBottom(true);
}

function saveCurrentTrip() {
  if (!currentTripData) {
    showToast("Create a trip plan before saving it.");
    return;
  }
  const saved = {
    query: currentUserQuery,
    answer: normalizeMarkdown(currentTripData.answer),
    itinerary: normalizeMarkdown(currentTripData.itinerary),
    savedAt: new Date().toISOString()
  };
  localStorage.setItem(SAVED_TRIP_STORAGE_KEY, JSON.stringify(saved));
  showToast("Trip saved on this device.");
}

function closeSidebar() {
  document.body.classList.remove("sidebar-open");
  byId("menuToggle").setAttribute("aria-expanded", "false");
}

function showChatWorkspace() {
  byId("workspaceTopbar").classList.remove("hidden");
  byId("mainWorkspace").classList.remove("hidden");
  byId("agentsPage").classList.add("hidden");
  byId("composerDock").classList.remove("hidden");
}

function showAgentsPage() {
  byId("workspaceTopbar").classList.add("hidden");
  byId("mainWorkspace").classList.add("hidden");
  byId("agentsPage").classList.remove("hidden");
  byId("composerDock").classList.add("hidden");
  closeSidebar();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function handleNavigation(destination) {
  closeSidebar();
  if (destination === "landing") {
    setActiveView("landing");
    document.querySelectorAll(".nav-link").forEach((link) => {
      link.classList.toggle("active", link.dataset.nav === destination);
    });
    return;
  }
  if (destination === "agents") {
    showAgentsPage();
    document.querySelectorAll(".nav-link").forEach((link) => {
      link.classList.toggle("active", link.dataset.nav === destination);
    });
    return;
  }

  showChatWorkspace();
  if (destination === "home") {
    byId("savedSection").classList.add("hidden");
    byId("mainWorkspace").scrollTo({ top: 0, behavior: "smooth" });
    byId("userInput").focus({ preventScroll: true });
  } else if (destination === "chats") {
    if (!scrollToTarget("resultSection")) showToast("Start a trip to see your conversation here.");
  } else if (destination === "trips") {
    if (!scrollToTarget("finalPlanCard")) showToast("Your itinerary will appear here after you plan a trip.");
  } else if (destination === "explore") {
    setActiveView("landing");
    return;
  } else if (destination === "saved") {
    showSavedTrips();
  }

  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("active", link.dataset.nav === destination);
  });
}

function chooseCategory(button) {
  document.querySelectorAll(".category-pill").forEach((pill) => pill.classList.remove("selected"));
  button.classList.add("selected");
  const targetId = CATEGORY_TARGETS[button.dataset.category];

  if (targetId && scrollToTarget(targetId)) return;
  if (!byId("userInput").value.trim()) {
    setPrompt(button.dataset.sample || "");
  } else {
    byId("userInput").focus();
  }
}

function insertConstraint(value) {
  const input = byId("userInput");
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.setRangeText(value, start, end, "end");
  input.focus();
  resizePrompt();
  byId("constraintMenu").classList.add("hidden");
  byId("constraintToggle").setAttribute("aria-expanded", "false");
}

function copyResult() {
  if (!latestAnswerMarkdown) {
    showToast("There is no plan to copy yet.");
    return;
  }
  navigator.clipboard.writeText(latestAnswerMarkdown)
    .then(() => showToast("Plan copied."))
    .catch(() => showError("Could not copy the plan."));
}

function downloadPDF() {
  const section = byId("resultSection");
  if (!latestAnswerMarkdown || typeof html2pdf === "undefined") {
    showError("The plan or PDF tool is not available yet.");
    return;
  }

  const options = {
    margin: 0.5,
    filename: "tripmate-travel-plan.pdf",
    image: { type: "jpeg", quality: 0.96 },
    html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff" },
    jsPDF: { unit: "in", format: "a4", orientation: "portrait" },
    pagebreak: { mode: ["css", "legacy"] }
  };
  html2pdf().set(options).from(section).save()
    .catch(() => showError("Could not download the plan as a PDF."));
}

byId("composerForm").addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage();
});

byId("mainWorkspace").addEventListener("scroll", () => {
  if (manualScrollActive) {
    shouldFollowChat = isChatNearBottom();
  }
}, { passive: true });
byId("mainWorkspace").addEventListener("wheel", noteManualChatScroll, { passive: true });
byId("mainWorkspace").addEventListener("touchmove", noteManualChatScroll, { passive: true });
byId("mainWorkspace").addEventListener("keydown", (event) => {
  if (
    event.target === byId("mainWorkspace") &&
    ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(event.key)
  ) {
    noteManualChatScroll();
  }
});
new MutationObserver(() => scrollChatToBottom())
  .observe(byId("mainWorkspace"), { childList: true, subtree: true });

byId("userInput").addEventListener("input", resizePrompt);
byId("userInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});

byId("newTripBtn").addEventListener("click", startNewTrip);
byId("approveBtn").addEventListener("click", () => submitApproval(true));
byId("reviseBtn").addEventListener("click", () => submitApproval(false));
byId("agentsBackToChat").addEventListener("click", () => handleNavigation("chats"));
byId("saveTripBtn").addEventListener("click", saveCurrentTrip);
document.querySelector(".copy-btn").addEventListener("click", copyResult);
document.querySelector(".download-btn").addEventListener("click", downloadPDF);

document.querySelectorAll(".category-pill").forEach((pill) => {
  pill.addEventListener("click", () => chooseCategory(pill));
});

document.querySelectorAll(".nav-link, .wordmark").forEach((link) => {
  link.addEventListener("click", (event) => {
    if (link.tagName === "A") event.preventDefault();
    handleNavigation(link.dataset.nav || "home");
  });
});

document.querySelectorAll("[data-view]").forEach((control) => {
  control.addEventListener("click", (event) => {
    if (control.tagName === "A") event.preventDefault();
    setActiveView(control.dataset.view);
  });
});

document.querySelectorAll("[data-insert]").forEach((button) => {
  button.addEventListener("click", () => insertConstraint(button.dataset.insert));
});

byId("constraintToggle").addEventListener("click", () => {
  const menu = byId("constraintMenu");
  const isOpen = menu.classList.toggle("hidden") === false;
  byId("constraintToggle").setAttribute("aria-expanded", String(isOpen));
});

byId("menuToggle").addEventListener("click", () => {
  const isOpen = document.body.classList.toggle("sidebar-open");
  byId("menuToggle").setAttribute("aria-expanded", String(isOpen));
});

byId("sidebarOverlay").addEventListener("click", closeSidebar);
window.addEventListener("resize", () => scrollChatToBottom());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeSidebar();
    byId("constraintMenu").classList.add("hidden");
    byId("constraintToggle").setAttribute("aria-expanded", "false");
  }
});

window.addEventListener("hashchange", () => {
  setActiveView(window.location.hash === "#chat" ? "chat" : "landing", false);
});

setActiveView(window.location.hash === "#chat" ? "chat" : "landing", false);
resizePrompt();
