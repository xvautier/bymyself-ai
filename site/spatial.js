(() => {
  "use strict";

  const explorer = document.getElementById("spatial-explorer");
  if (!explorer) return;

  const body = explorer.querySelector(".spatial-body");
  const canvas = document.getElementById("spatial-canvas");
  const help = document.getElementById("spatial-help");
  const recordList = document.getElementById("spatial-records");
  const detail = document.getElementById("spatial-selected");
  const context = canvas.getContext("2d");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const records = [
    {
      title: "Better handoffs",
      kind: "Decision",
      project: "Studio handbook",
      text: "Keep short decision notes beside the work. Someone joining a project should understand what we chose and what would make us reconsider."
    },
    {
      title: "A quieter morning",
      kind: "Idea",
      project: "Personal routines",
      text: "Try a 20-minute writing window before opening messages. Leave one question at the end of the page to make tomorrow’s start easier."
    },
    {
      title: "What belongs offline?",
      kind: "Question",
      project: "Toolbox",
      text: "Could a useful tool still feel complete with Wi-Fi off? Start by checking the everyday tasks people do with information already on their computers."
    },
    {
      title: "A good field note",
      kind: "Observation",
      project: "Research practice",
      text: "Writing down who noticed an issue and when gave our notes more value than adding another category. Try keeping the original wording, too."
    },
    {
      title: "The first draft",
      kind: "Experiment",
      project: "Studio handbook",
      text: "Share one rough example with a teammate before polishing the whole guide. Ask what they would actually look for on a busy day."
    },
    {
      title: "A small glossary",
      kind: "Reference",
      project: "Toolbox",
      text: "A project glossary should fit on one screen. Give each term a plain-language definition and a short example of its use."
    }
  ];
  const cycle = records.length;
  const wrap = (number) => ((number % cycle) + cycle) % cycle;

  let target = 0;
  let position = 0;
  let frame = 0;
  let hitAreas = [];
  let gesture = null;

  function makeButton(text, click) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", click);
    return button;
  }

  const buttons = records.map((record, index) => makeButton(record.title, () => select(index)));
  const list = document.createElement("ul");
  for (const button of buttons) {
    const item = document.createElement("li");
    item.append(button);
    list.append(item);
  }
  const controls = document.createElement("div");
  controls.className = "spatial-controls";
  controls.append(makeButton("Previous", () => move(-1)), makeButton("Next", () => move(1)));
  recordList.append(list, controls);

  function select(index) {
    const distance = wrap(index - wrap(target));
    move(distance > cycle / 2 ? distance - cycle : distance);
  }

  function move(distance) {
    target += distance;
    const index = wrap(target);
    const record = records[index];
    for (const [buttonIndex, button] of buttons.entries()) {
      button.setAttribute("aria-pressed", String(index === buttonIndex));
    }
    const category = document.createElement("p");
    category.className = "spatial-kind";
    category.textContent = record.kind + " · " + record.project;
    const title = document.createElement("h3");
    title.textContent = record.title;
    const text = document.createElement("p");
    text.textContent = record.text;
    detail.replaceChildren(category, title, text);
    requestDraw();
  }

  function requestDraw() {
    if (context && !frame) frame = requestAnimationFrame(draw);
  }

  function line(x1, y1, x2, y2) {
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.stroke();
  }

  function drawFloor(width, height) {
    const glow = context.createRadialGradient(width * 0.5, height * 0.45, 0,
      width * 0.5, height * 0.45, width * 0.64);
    glow.addColorStop(0, "#263552");
    glow.addColorStop(0.65, "#111b2d");
    glow.addColorStop(1, "#080e19");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    const horizon = height * 0.44;
    context.strokeStyle = "#9aaccc25";
    context.lineWidth = 1;
    for (let step = -12; step <= 12; step += 1) {
      line(width * 0.5 + step * width * 0.023, horizon, width * 0.5 + step * width * 0.12, height);
    }
    for (let step = 0; step <= 12; step += 1) {
      const y = horizon + (height - horizon) * (step / 12) ** 2.1;
      line(0, y, width, y);
    }
    context.strokeStyle = "#a795de75";
    context.beginPath();
    context.ellipse(width * 0.5, height * 0.68, width * 0.33, height * 0.137, 0, 0, 2 * Math.PI);
    context.stroke();
  }

  function layoutCards(width, height) {
    return records.map((record, index) => {
      const angle = (index - position) * Math.PI * 2 / cycle;
      const depth = Math.cos(angle);
      const scale = 0.66 / (1 - depth * 0.34);
      const x = width / 2 + Math.sin(angle) * width * 0.36 * (0.7 + scale * 0.36);
      const foot = height * (0.68 + depth * 0.137);
      return {
        record,
        index,
        depth,
        x,
        y: foot - height * (0.2 + scale * 0.13),
        foot,
        width: Math.max(119, Math.min(199, width * 0.275)) * scale,
        height: Math.max(49, Math.min(74, width * 0.10)) * scale,
        scale
      };
    }).sort((left, right) => left.depth - right.depth);
  }

  function drawCard(card) {
    const {record, index, depth, x, y, foot, width, height, scale} = card;
    const left = x - width / 2;
    const top = y - height / 2;
    const active = index === wrap(target);
    context.globalAlpha = depth < -0.45 ? 0.65 : 1;
    context.strokeStyle = active ? "#caffb5" : "#b6c5ec8c";
    line(x, y + height / 2, x, foot);
    context.beginPath();
    context.ellipse(x, foot, 5 * scale, 2.5 * scale, 0, 0, 2 * Math.PI);
    context.fillStyle = active ? "#d9ffc2" : "#b6c5ec";
    context.fill();

    const radius = 8 * scale;
    context.beginPath();
    context.moveTo(left + radius, top);
    context.arcTo(left + width, top, left + width, top + height, radius);
    context.arcTo(left + width, top + height, left, top + height, radius);
    context.arcTo(left, top + height, left, top, radius);
    context.arcTo(left, top, left + width, top, radius);
    context.closePath();
    context.fillStyle = active ? "#d9ffc2" : "#182540";
    context.fill();
    context.strokeStyle = active ? "#eeffe1" : "#a6b8eb";
    context.stroke();

    const padding = Math.max(7, 12 * scale);
    context.textBaseline = "middle";
    context.fillStyle = active ? "#213a2c" : "#d3ddf4";
    context.font = "600 " + Math.max(8, 11 * scale) + "px system-ui, sans-serif";
    context.fillText(record.kind, left + padding, top + height * 0.33, width - 2 * padding);
    context.fillStyle = active ? "#0c2215" : "#fff";
    context.font = "700 " + Math.max(10, 16 * scale) + "px system-ui, sans-serif";
    context.fillText(record.title, left + padding, top + height * 0.67, width - 2 * padding);
    context.globalAlpha = 1;
  }

  function draw() {
    frame = 0;
    const {width, height} = canvas.getBoundingClientRect();
    if (!width || !height) {
      hitAreas = [];
      return;
    }
    const pixels = Math.min(window.devicePixelRatio || 1, 2);
    const bufferWidth = Math.round(width * pixels);
    const bufferHeight = Math.round(height * pixels);
    if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
      canvas.width = bufferWidth;
      canvas.height = bufferHeight;
    }
    context.setTransform(pixels, 0, 0, pixels, 0, 0);
    const delta = target - position;
    position = reduceMotion.matches || Math.abs(delta) < 0.006 ? target : position + delta * 0.18;
    drawFloor(width, height);
    hitAreas = layoutCards(width, height);
    for (const card of hitAreas) drawCard(card);
    if (position !== target) requestDraw();
  }

  function cardAt(event) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    for (let i = hitAreas.length - 1; i >= 0; i -= 1) {
      const card = hitAreas[i];
      if (Math.abs(x - card.x) <= card.width / 2 && Math.abs(y - card.y) <= card.height / 2) return card;
    }
    return null;
  }

  if (context) {
    canvas.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const {key} = event;
      if (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown") {
        event.preventDefault();
        move(key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1);
      } else if (key === "Home" || key === "End") {
        event.preventDefault();
        select(key === "Home" ? 0 : cycle - 1);
      }
    });
    canvas.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      gesture = {id: event.pointerId, x: event.clientX, y: event.clientY};
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (event.pointerType === "mouse") canvas.classList.toggle("has-target", !!cardAt(event));
    });
    canvas.addEventListener("pointerleave", () => canvas.classList.remove("has-target"));
    canvas.addEventListener("pointerup", (event) => {
      if (gesture?.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      gesture = null;
      if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        move(dx < 0 ? 1 : -1);
      } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
        const card = cardAt(event);
        if (card) select(card.index);
      }
    });
    canvas.addEventListener("pointercancel", () => { gesture = null; });
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(requestDraw);
      observer.observe(canvas);
    } else {
      window.addEventListener("resize", requestDraw);
    }
    document.addEventListener("bymyself:themechange", requestDraw);
    reduceMotion.addEventListener?.("change", requestDraw);
  } else {
    canvas.hidden = true;
    help.textContent = "Choose an example record to explore the archive.";
  }

  body.hidden = false;
  move(0);
})();
