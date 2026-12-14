"use strict";

(() => {
  const get = (id) => document.getElementById(id);
  const form = get("generate-form");
  const textInput = get("problem-text");
  const fileInput = get("problem-image");
  const generateButton = get("generate-button");
  const progressSection = get("progress-section");
  const notice = get("notice");
  const image = get("result-image");
  let busy = false;
  const objectURLs = new Set();
  const bridgeOrigin = "https://mathsketch-lite-app-20261208.aurora-ray-3672.chatgpt.site";
  const localBridge = false;
  const bridgeNetworkHint = "请先在这台电脑启动 MathSketch，并允许此网页访问本地网络后重试。";

  function apiFetch(url, options) {
    if (!localBridge) return fetch(url, options);
    return fetch(`http://127.0.0.1:8001${url}`, {
      ...options,
      credentials: "omit",
      targetAddressSpace: "loopback",
    });
  }

  function isNetworkError(error) {
    return error instanceof TypeError || error.name === "TypeError" || error.name === "NotAllowedError";
  }

  // Each problem type ships with one verified example as the textarea's real
  // value, so a plain click on "生成示意图" generates it. The first focus/click
  // clears it for the user's own question; afterwards the field behaves normally.
  const EXAMPLE_QUESTIONS = {
    journey: "甲、乙分别从A、B两地同时相向出发，各自速度不变，到达端点立即折返，全程不休息。第一次相遇处距A地70千米，第二次迎面相遇处距B地50千米，第二次相遇前两人都已到过对方的出发点并折返。A、B两地相距多少千米？",

  };
  const currentExample = () => EXAMPLE_QUESTIONS["journey"] || EXAMPLE_QUESTIONS.journey;
  let exampleActive = textInput.value.trim() === currentExample();

  function clearExample() {
    if (!exampleActive) return;
    if (textInput.value.trim() !== currentExample()) { exampleActive = false; return; }
    exampleActive = false;
    textInput.value = "";
  }
  textInput.addEventListener("focus", clearExample);
  textInput.addEventListener("click", clearExample);

  const placeholders = {
    journey: "输入行程问题文字，或上传题目图片",

  };

  function announce(message) {
    get("task-announcement").textContent = message;
  }

  function showNotice(message, questions = [], clarification = false) {
    notice.hidden = false;
    notice.classList.toggle("clarification", clarification);
    get("notice-message").textContent = message;
    const list = get("notice-questions");
    list.replaceChildren();
    for (const question of questions) {
      const li = document.createElement("li");
      li.textContent = String(question);
      list.append(li);
    }
    list.hidden = questions.length === 0;
    announce([message, ...questions].join(" "));
  }

  function setBusy(value) {
    busy = value;
    generateButton.disabled = value;
    get("generate-label").textContent = value ? "正在生成…" : "生成示意图";
    textInput.disabled = value;
    fileInput.disabled = value;
    get("remove-image").disabled = value;
    document.querySelectorAll('input[name="kind"]').forEach((radio) => { radio.disabled = value; });
    get("preview-area").setAttribute("aria-busy", String(value));
  }

  function resetResult() {
    image.hidden = true;
    image.removeAttribute("src");
    for (const url of objectURLs) URL.revokeObjectURL(url);
    objectURLs.clear();
    get("download-svg").removeAttribute("href");
    get("download-png").removeAttribute("href");
    get("result-actions").hidden = true;
    get("empty-preview").hidden = false;
    get("empty-title").textContent = "正在生成…";
  }

  function updateProgress(task) {
    progressSection.hidden = false;
    const value = Number(task.progress);
    const progress = Number.isFinite(value) ? Math.max(0, Math.min(task.status === "completed" ? 100 : 99, Math.floor(value))) : get("task-progress").value;
    get("task-progress").value = progress;
    get("task-progress").textContent = `${progress}%`;
    get("progress-value").textContent = `${progress}%`;
    get("progress-stage").textContent = task.stage || "正在处理";
    announce(`${task.stage || "正在处理"}，${progress}%`);
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await apiFetch(url, { ...options, signal: controller.signal });
      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error("服务返回了无法读取的结果，请稍后重试。");
      }
      if (!response.ok) {
        const detail = typeof data.detail === "string" ? data.detail : typeof data.message === "string" ? data.message : "请求未完成，请检查输入后重试。";
        throw new Error(detail);
      }
      return data;
    } catch (error) {
      if (error.name === "AbortError") throw new Error(localBridge ? `连接超时。${bridgeNetworkHint}` : "连接超时，请重试。");
      if (isNetworkError(error)) throw new Error(localBridge ? bridgeNetworkHint : "网络连接中断，请重试。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function blobURL(blob) {
    const url = URL.createObjectURL(blob);
    objectURLs.add(url);
    return url;
  }

  function fileDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("图片读取失败，请重新选择。"));
      reader.onerror = () => reject(new Error("图片读取失败，请重新选择。"));
      reader.onabort = () => reject(new Error("图片读取已中断，请重试。"));
      reader.readAsDataURL(file);
    });
  }

  function loadSvg(url) {
    return new Promise((resolve, reject) => {
      const picture = new Image();
      picture.onload = () => resolve(picture);
      picture.onerror = () => reject(new Error("图片渲染失败，请重新生成。"));
      picture.src = url;
    });
  }

  async function makePNG(picture) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const width = picture.naturalWidth;
    const height = picture.naturalHeight;
    if (!width || !height) throw new Error("图片尺寸无效，请重新生成。");
    const scale = Math.min(2, 4096 / width, 4096 / height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("当前浏览器无法导出 PNG。");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG 导出失败，请重新生成。")), "image/png");
      });
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  async function finishRendered(task) {
    if (typeof task.recognized_text === "string") textInput.value = task.recognized_text;
    if (task.token_usage) console.info("MathSketch Token usage", task.token_usage);
    if (typeof task.id !== "string" || !task.id || typeof task.svg !== "string" || !task.svg.includes("<svg")) {
      throw new Error("图片内容无效，请重新生成。");
    }
    const svgURL = blobURL(new Blob([task.svg], { type: "image/svg+xml;charset=utf-8" }));
    try {
      const picture = await loadSvg(svgURL);
      image.src = svgURL;
      image.hidden = false;
      get("empty-preview").hidden = true;
      const pngBlob = await makePNG(picture);
      updateProgress({ status: "running", progress: 95, stage: "正在准备下载" });
      const pngURL = blobURL(pngBlob);
      get("download-svg").href = svgURL;
      get("download-png").href = pngURL;
      get("result-actions").hidden = false;
      updateProgress({ status: "completed", progress: 100, stage: "已完成" });
      announce("示意图已生成，可以保存 PNG 或 SVG 图片。");
    } catch (error) {
      image.hidden = true;
      image.removeAttribute("src");
      get("empty-preview").hidden = false;
      for (const url of objectURLs) URL.revokeObjectURL(url);
      objectURLs.clear();
      throw error;
    }
  }

  async function generate(payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);
    let reader;
    try {
      const response = await apiFetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/x-ndjson" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        let detail;
        try { detail = await response.json(); } catch { detail = null; }
        throw new Error(detail && (detail.message || detail.detail) || "请求未完成，请重试。");
      }
      if (!response.body) throw new Error("浏览器无法读取生成进度，请更换浏览器后重试。");
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let terminal = false;
      async function consume(value) {
        if (!value.trim()) return;
        let task;
        try { task = JSON.parse(value); } catch { throw new Error("生成响应异常，请重试。"); }
        if (!task || typeof task !== "object") throw new Error("生成响应异常，请重试。");
        if (typeof task.progress === "number") updateProgress(task);
        if (task.status === "rendered") {
          await finishRendered(task);
          terminal = true;
        } else if (task.status === "needs_clarification") {
          get("empty-title").textContent = "补充条件后再生成";
          get("progress-stage").textContent = "请补充条件";
          showNotice(task.message || "请补充以下信息", Array.isArray(task.questions) ? task.questions : [], true);
          terminal = true;
        } else if (task.status === "failed") {
          throw new Error(task.message || "生成未完成，请重试。");
        } else if (task.status !== "running") {
          throw new Error("生成响应异常，请重试。");
        }
      }
      while (!terminal) {
        const { value, done } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (buffer.length > 4 * 1024 * 1024) throw new Error("生成响应过大，请重试。");
        let boundary;
        while (!terminal && (boundary = buffer.indexOf("\n")) !== -1) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 1);
          await consume(event);
        }
        if (done) {
          if (!terminal && buffer.trim()) await consume(buffer);
          if (!terminal) throw new Error(localBridge ? `本机连接已中断。${bridgeNetworkHint}` : "连接已中断，请重新生成。");
          break;
        }
      }
    } catch (error) {
      if (error.name === "AbortError") throw new Error(localBridge ? `生成超时。${bridgeNetworkHint}` : "生成超时，请重试。");
      if (isNetworkError(error)) throw new Error(localBridge ? bridgeNetworkHint : "网络连接中断，请重试。");
      throw error;
    } finally {
      clearTimeout(timer);
      if (reader) {
        try { await reader.cancel(); } catch { /* The stream may already be closed. */ }
        reader.releaseLock();
      }
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    notice.hidden = true;
    const text = textInput.value.trim();
    const file = fileInput.files[0];
    if (!text && !file) {
      showNotice("请先输入完整题目，或上传一张题目图片。");
      textInput.focus();
      return;
    }
    if (file && file.size > 5 * 1024 * 1024) {
      showNotice("图片超过 5 MB，请压缩后重新上传。");
      return;
    }
    resetResult();
    updateProgress({ progress: 0, status: "queued", stage: "正在提交题目" });
    setBusy(true);
    try {
      const dataURL = file ? await fileDataURL(file) : null;
      await generate({ kind: "journey", text, image: dataURL });
    } catch (error) {
      get("empty-title").textContent = "本次未能生成";
      get("progress-stage").textContent = "处理未完成";
      showNotice(error.message || "发生错误，请稍后重试。");
    } finally {
      setBusy(false);
    }
  });

  document.querySelectorAll('input[name="kind"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      textInput.placeholder = placeholders[radio.value];
      // While untouched, the field follows the selected type's example.
      if (exampleActive) textInput.value = EXAMPLE_QUESTIONS[radio.value] || "";
    });
  });

  function resetFile() {
    fileInput.value = "";
    get("upload-title").textContent = "或上传题目图片";
    get("upload-description").textContent = "PNG、JPG、WebP，最大 5 MB";
    get("remove-image").hidden = true;
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    notice.hidden = true;
    if (!file) { resetFile(); return; }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      resetFile();
      showNotice("请选择 PNG、JPG 或 WebP 格式的题目图片。");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      resetFile();
      showNotice("图片超过 5 MB，请压缩后重新上传。");
      return;
    }
    get("upload-title").textContent = file.name;
    get("upload-description").textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · 已选择`;
    get("remove-image").hidden = false;
  });
  get("remove-image").addEventListener("click", () => {
    resetFile();
    notice.hidden = true;
    fileInput.focus();
  });

  image.addEventListener("error", () => {
    if (!image.getAttribute("src")) return;
    image.hidden = true;
    get("empty-preview").hidden = false;
    get("empty-title").textContent = "图片预览加载失败";
    announce("图片预览加载失败，可以尝试保存图片。");
  });

  window.addEventListener("beforeunload", () => {
    for (const url of objectURLs) URL.revokeObjectURL(url);
    objectURLs.clear();
  });

  // Keep native form submission blocked until every handler is ready.
  generateButton.disabled = false;
})();

