const errorMessage = document.querySelector("#dashboard-error");
const number = new Intl.NumberFormat("es-MX");
const decimal = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const realtimeStatus = document.querySelector("#realtime-status");
const realtimeStatusCopy = document.querySelector("#realtime-status-copy");
const realtimeFeed = document.querySelector("#realtime-feed");
let realtimeSocket;
let reconnectTimer;
let heartbeatTimer;
let analyticsTimer;
let reconnectAttempts = 0;
let leavingPage = false;

const typeLabels = {
  mensaje: "Mensajes",
  comentario: "Comentarios",
  reaccion: "Reacciones",
  respuesta_encuesta: "Encuestas",
  rsvp_evento: "RSVP eventos",
};
const sentimentLabels = { positivo: "Positivo", neutral: "Neutral", negativo: "Negativo" };
const sentimentColors = { positivo: "#39d6c5", neutral: "#7c5cff", negativo: "#ff6f7f" };

function redirectToLogin() {
  window.location.replace("/login");
}

async function getJson(url) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (response.status === 401) {
    redirectToLogin();
    throw new Error("La sesión expiró.");
  }
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "No fue posible cargar la información.");
  return body;
}

function renderBars(items) {
  const chart = document.querySelector("#type-chart");
  chart.replaceChildren();
  const maximum = Math.max(1, ...items.map((item) => item.count));
  if (items.length === 0) {
    chart.textContent = "Sin interacciones para representar.";
    chart.classList.add("chart-empty");
    return;
  }
  chart.classList.remove("chart-empty");
  for (const item of items) {
    const row = document.createElement("div");
    const label = document.createElement("span");
    const track = document.createElement("div");
    const bar = document.createElement("i");
    const value = document.createElement("strong");
    label.textContent = typeLabels[item.key] || item.key;
    bar.style.width = `${(item.count / maximum) * 100}%`;
    value.textContent = number.format(item.count);
    track.append(bar);
    row.append(label, track, value);
    chart.append(row);
  }
}

function renderDonut(items, total) {
  const donut = document.querySelector("#sentiment-donut");
  const legend = document.querySelector("#sentiment-legend");
  const totalValue = Math.max(0, total);
  let cursor = 0;
  const segments = [];
  legend.replaceChildren();
  for (const item of items) {
    const start = totalValue ? (cursor / totalValue) * 360 : 0;
    cursor += item.count;
    const end = totalValue ? (cursor / totalValue) * 360 : 0;
    const color = sentimentColors[item.key] || "#9ca5bb";
    segments.push(`${color} ${start}deg ${end}deg`);
    const legendItem = document.createElement("li");
    const swatch = document.createElement("i");
    const label = document.createElement("span");
    const value = document.createElement("strong");
    swatch.style.backgroundColor = color;
    label.textContent = sentimentLabels[item.key] || item.key;
    value.textContent = `${number.format(item.count)} · ${totalValue ? Math.round((item.count / totalValue) * 100) : 0}%`;
    legendItem.append(swatch, label, value);
    legend.append(legendItem);
  }
  donut.style.background = totalValue
    ? `conic-gradient(${segments.join(", ")})`
    : "conic-gradient(#293047 0deg 360deg)";
  document.querySelector("#donut-total").textContent = number.format(totalValue);
}

function renderHeatmap(cells) {
  const chart = document.querySelector("#heatmap-chart");
  const days = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const blocks = ["00–05", "06–11", "12–17", "18–23"];
  const maximum = Math.max(1, ...cells.map((cell) => cell.count));
  const byPosition = new Map(cells.map((cell) => [`${cell.day}:${cell.block}`, cell.count]));
  chart.replaceChildren();
  const corner = document.createElement("span");
  corner.className = "heatmap-axis";
  corner.textContent = "UTC";
  chart.append(corner);
  for (const block of blocks) {
    const heading = document.createElement("span");
    heading.className = "heatmap-axis";
    heading.textContent = block;
    chart.append(heading);
  }
  for (let day = 0; day < days.length; day += 1) {
    const label = document.createElement("span");
    label.className = "heatmap-axis heatmap-day";
    label.textContent = days[day];
    chart.append(label);
    for (let block = 0; block < blocks.length; block += 1) {
      const count = byPosition.get(`${day}:${block}`) || 0;
      const cell = document.createElement("span");
      cell.className = "heatmap-cell";
      const intensity = count / maximum;
      cell.style.setProperty("--heat-fill", String(0.07 + intensity * 0.72));
      cell.style.setProperty("--heat-border", String(0.12 + intensity * 0.48));
      cell.textContent = number.format(count);
      cell.title = `${days[day]}, ${blocks[block]} UTC: ${number.format(count)} interacciones`;
      chart.append(cell);
    }
  }
}

function renderTimeline(points) {
  const chart = document.querySelector("#timeline-chart");
  chart.replaceChildren();
  if (points.length === 0) {
    chart.textContent = "Sin actividad temporal disponible.";
    chart.classList.add("chart-empty");
    return;
  }
  chart.classList.remove("chart-empty");
  const width = 900;
  const height = 250;
  const padding = { top: 24, right: 24, bottom: 46, left: 46 };
  const maximum = Math.max(1, ...points.map((point) => point.count));
  const x = (index) => padding.left + (index / Math.max(1, points.length - 1)) * (width - padding.left - padding.right);
  const y = (value) => height - padding.bottom - (value / maximum) * (height - padding.top - padding.bottom);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("aria-hidden", "true");
  for (let step = 0; step <= 3; step += 1) {
    const value = Math.round((maximum / 3) * step);
    const gridline = document.createElementNS(svg.namespaceURI, "line");
    gridline.setAttribute("x1", String(padding.left));
    gridline.setAttribute("x2", String(width - padding.right));
    gridline.setAttribute("y1", String(y(value)));
    gridline.setAttribute("y2", String(y(value)));
    gridline.setAttribute("class", "timeline-gridline");
    svg.append(gridline);
  }
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index)},${y(point.count)}`).join(" ");
  const area = document.createElementNS(svg.namespaceURI, "path");
  area.setAttribute("d", `${path} L${x(points.length - 1)},${height - padding.bottom} L${x(0)},${height - padding.bottom} Z`);
  area.setAttribute("class", "timeline-area");
  const line = document.createElementNS(svg.namespaceURI, "path");
  line.setAttribute("d", path);
  line.setAttribute("class", "timeline-line");
  svg.append(area, line);
  points.forEach((point, index) => {
    const circle = document.createElementNS(svg.namespaceURI, "circle");
    circle.setAttribute("cx", String(x(index)));
    circle.setAttribute("cy", String(y(point.count)));
    circle.setAttribute("r", "4");
    circle.setAttribute("class", "timeline-dot");
    const title = document.createElementNS(svg.namespaceURI, "title");
    title.textContent = `${point.date}: ${number.format(point.count)} interacciones`;
    circle.append(title);
    svg.append(circle);
    if (index % 3 === 0 || index === points.length - 1) {
      const label = document.createElementNS(svg.namespaceURI, "text");
      label.setAttribute("x", String(x(index)));
      label.setAttribute("y", String(height - 17));
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("class", "timeline-label");
      label.textContent = new Date(`${point.date}T00:00:00Z`).toLocaleDateString("es-MX", {
        day: "2-digit",
        month: "short",
        timeZone: "UTC",
      });
      svg.append(label);
    }
  });
  chart.append(svg);
}

function renderAnalytics(analytics) {
  const totals = analytics.totals;
  document.querySelector("#metric-interactions").textContent = number.format(totals.interactions);
  document.querySelector("#metric-participants").textContent = number.format(totals.members);
  document.querySelector("#metric-reactions").textContent = number.format(totals.reactions);
  document.querySelector("#metric-sentiment").textContent = totals.averageSentiment === null ? "Sin datos" : decimal.format(totals.averageSentiment);
  document.querySelector("#sentiment-card").dataset.sentiment = totals.averageSentiment === null
    ? "neutral"
    : totals.averageSentiment >= 0.2
      ? "positive"
      : totals.averageSentiment <= -0.2
        ? "negative"
        : "neutral";
  renderBars(analytics.byType);
  renderDonut(analytics.bySentiment, totals.interactions);
  renderHeatmap(analytics.heatmap);
  renderTimeline(analytics.timeline);
  document.querySelector("#analytics-updated").textContent = `Datos recalculados ${new Date(analytics.generatedAt).toLocaleString("es-MX")}`;
}

async function refreshAnalytics() {
  try {
    renderAnalytics(await getJson("/api/dashboard/analitica"));
    errorMessage.textContent = "";
  } catch (error) {
    errorMessage.textContent = error.message || "No fue posible recalcular el dashboard.";
  }
}

async function loadDashboard() {
  try {
    const [session, summary, analytics] = await Promise.all([
      getJson("/api/auth/session"),
      getJson("/api/dashboard/resumen"),
      getJson("/api/dashboard/analitica"),
    ]);
    document.querySelector("#account-name").textContent = session.user.username;
    document.querySelector("#account-role").textContent = session.user.role;
    document.querySelector("#member-context").textContent = `${number.format(summary.miembros)} miembros · ${number.format(summary.miembrosActivos)} activos · ${number.format(summary.miembrosEnRiesgo)} en riesgo`;
    renderAnalytics(analytics);
    connectRealtime();
  } catch (error) {
    errorMessage.textContent = error.message || "No fue posible cargar el dashboard.";
  }
}

function setRealtimeStatus(state, message) {
  realtimeStatus.dataset.state = state;
  realtimeStatusCopy.textContent = message;
}

function showRealtimeEvent(event) {
  const labels = {
    "interaccion.creada": "Creada",
    "interaccion.actualizada": "Actualizada",
    "interaccion.eliminada": "Eliminada",
  };
  const label = labels[event.type];
  if (!label || !event.data?.id_interaccion) return;
  realtimeFeed.querySelector(".realtime-empty")?.remove();
  const item = document.createElement("li");
  const action = document.createElement("strong");
  const identifier = document.createElement("span");
  const time = document.createElement("time");
  action.textContent = label;
  identifier.textContent = `${event.data.id_interaccion} · ${typeLabels[event.data.tipo] || event.data.tipo}`;
  const occurredAt = new Date(event.occurredAt);
  time.dateTime = event.occurredAt;
  time.textContent = occurredAt.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  item.append(action, identifier, time);
  realtimeFeed.prepend(item);
  while (realtimeFeed.children.length > 8) realtimeFeed.lastElementChild.remove();
}

function scheduleAnalyticsRefresh() {
  window.clearTimeout(analyticsTimer);
  analyticsTimer = window.setTimeout(refreshAnalytics, 120);
}

function scheduleReconnect() {
  if (leavingPage || reconnectTimer) return;
  const delay = Math.min(1000 * 2 ** reconnectAttempts, 15000);
  reconnectAttempts += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = undefined;
    connectRealtime();
  }, delay);
}

function connectRealtime() {
  if (leavingPage || realtimeSocket?.readyState === WebSocket.OPEN) return;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  setRealtimeStatus("connecting", "Conectando en tiempo real…");
  realtimeSocket = new WebSocket(`${protocol}//${window.location.host}/ws/interacciones`);
  realtimeSocket.addEventListener("open", () => {
    reconnectAttempts = 0;
    setRealtimeStatus("connected", "Actualizaciones en tiempo real");
    heartbeatTimer = window.setInterval(() => {
      if (realtimeSocket.readyState === WebSocket.OPEN) realtimeSocket.send(JSON.stringify({ type: "ping" }));
    }, 25000);
  });
  realtimeSocket.addEventListener("message", (message) => {
    try {
      const event = JSON.parse(message.data);
      if (event.type?.startsWith("interaccion.")) {
        showRealtimeEvent(event);
        scheduleAnalyticsRefresh();
      }
    } catch {
      setRealtimeStatus("disconnected", "Evento no reconocido");
    }
  });
  realtimeSocket.addEventListener("close", () => {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    setRealtimeStatus("disconnected", "Reconectando…");
    scheduleReconnect();
  });
  realtimeSocket.addEventListener("error", () => realtimeSocket.close());
}

document.querySelector("#logout-button").addEventListener("click", async () => {
  const button = document.querySelector("#logout-button");
  button.disabled = true;
  leavingPage = true;
  window.clearTimeout(reconnectTimer);
  window.clearTimeout(analyticsTimer);
  window.clearInterval(heartbeatTimer);
  realtimeSocket?.close(1000, "Cierre de sesion");
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } finally {
    redirectToLogin();
  }
});

void loadDashboard();
