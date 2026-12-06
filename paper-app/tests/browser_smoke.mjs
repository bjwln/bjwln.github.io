import { spawn } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const chromeCandidates = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];
const baseUrl = process.env.PAPER_SMOKE_URL || "http://127.0.0.1:8000";
const username = process.env.PAPER_SMOKE_USERNAME || "student01";
const password = process.env.PAPER_SMOKE_PASSWORD || "browser-pass-123";
const uploadPath = resolve("README.md");
const debugPort = 9223;

async function firstExisting(paths) {
  for (const path of paths) {
    try {
      await access(path);
      return path;
    } catch {
      // Continue to the next browser.
    }
  }
  throw new Error("Chrome or Edge was not found");
}

async function waitFor(check, label, timeout = 15000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      const listeners = this.listeners.get(message.method) || [];
      for (const listener of listeners.splice(0)) listener(message.params);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const listeners = this.listeners.get(method) || [];
      const timer = setTimeout(() => {
        this.listeners.set(
          method,
          (this.listeners.get(method) || []).filter((item) => item !== wrapped)
        );
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeout);
      const wrapped = (params) => {
        clearTimeout(timer);
        resolve(params);
      };
      listeners.push(wrapped);
      this.listeners.set(method, listeners);
    });
  }
}

async function main() {
  const chromePath = await firstExisting(chromeCandidates);
  const profileDir = await mkdtemp(join(tmpdir(), "paper-app-chrome-"));
  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-allow-origins=*",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        return response.ok;
      } catch {
        return false;
      }
    }, "Chrome DevTools");

    const targets = await (
      await fetch(`http://127.0.0.1:${debugPort}/json/list`)
    ).json();
    const page = targets.find((target) => target.type === "page");
    if (!page) throw new Error("No browser page target was found");

    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    const cdp = new CdpClient(socket);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("DOM.enable");
    await cdp.send("Network.enable");

    const browserErrors = [];
    for (const method of ["Runtime.exceptionThrown", "Network.loadingFailed"]) {
      const listeners = cdp.listeners.get(method) || [];
      listeners.push((params) => browserErrors.push({ method, params }));
      cdp.listeners.set(method, listeners);
    }

    async function evaluate(expression) {
      const result = await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text || "Browser evaluation failed");
      }
      return result.result.value;
    }

    async function navigate(url) {
      const loaded = cdp.once("Page.loadEventFired");
      await cdp.send("Page.navigate", { url });
      await loaded;
    }

    async function setViewport(width, height, mobile = false) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile,
      });
    }

    async function screenshot(name) {
      const image = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const path = join(tmpdir(), name);
      await writeFile(path, Buffer.from(image.data, "base64"));
      return path;
    }

    await setViewport(1440, 1000);
    await navigate(`${baseUrl}/login`);
    const loginTitle = await evaluate("document.title");
    const desktopLogin = await screenshot("paper-login-desktop.png");

    await setViewport(390, 844, true);
    const mobileLoginOverflow = await evaluate(
      "document.documentElement.scrollWidth > window.innerWidth"
    );
    const mobileLogin = await screenshot("paper-login-mobile.png");

    await setViewport(1440, 1000);
    await evaluate(`
      (() => {
        document.querySelector('[name="username"]').value = ${JSON.stringify(username)};
        document.querySelector('[name="password"]').value = ${JSON.stringify(password)};
        document.querySelector("form").requestSubmit();
      })()
    `);
    await waitFor(
      async () => (await evaluate("location.pathname")) === "/",
      "dashboard login"
    );
    await waitFor(
      async () => (await evaluate("document.querySelector('.panel.active')?.id")) === "library",
      "dashboard UI"
    );
    const dashboardTitle = await evaluate("document.title");
    const desktopDashboard = await screenshot("paper-dashboard-desktop.png");
    await evaluate(
      `document.getElementById("import-classroom-examples").click()`
    );
    await waitFor(
      async () => {
        const count = await evaluate(
          "Number.parseInt(document.getElementById('document-count').textContent, 10) || 0"
        );
        return count >= 2;
      },
      "classroom examples"
    );
    const classroomImportMessage = await evaluate(
      "document.getElementById('upload-message').textContent"
    );

    await evaluate(`document.querySelector('[data-tab="model"]').click()`);
    await waitFor(
      async () => (await evaluate("document.querySelector('.panel.active')?.id")) === "model",
      "model panel"
    );
    await evaluate(`
      (() => {
        document.getElementById("personal-model-label").value = "浏览器测试模型";
        document.getElementById("personal-model-name").value = "browser-smoke-model";
        document.getElementById("personal-model-base-url").value = "https://example.com/v1";
        document.getElementById("personal-model-api-key").value = "browser-smoke-secret";
        document.getElementById("personal-model-form").requestSubmit();
      })()
    `);
    await waitFor(
      async () => {
        const text = await evaluate(
          "document.getElementById('personal-model-list').textContent"
        );
        return text.includes("浏览器测试模型");
      },
      "personal model card"
    );
    const personalModelCard = await evaluate(
      "document.querySelector('.personal-model-card')?.textContent"
    );
    const modelBadge = await evaluate(
      "document.getElementById('mode-badge').textContent"
    );
    const desktopModel = await screenshot("paper-model-desktop.png");
    await evaluate(`document.querySelector('[data-tab="library"]').click()`);

    const rootDocument = await cdp.send("DOM.getDocument", { depth: -1 });
    const fileInput = await cdp.send("DOM.querySelector", {
      nodeId: rootDocument.root.nodeId,
      selector: "#upload-files",
    });
    const initialDocumentCount = await evaluate(
      "Number.parseInt(document.getElementById('document-count').textContent, 10) || 0"
    );
    await cdp.send("DOM.setFileInputFiles", {
      files: [uploadPath],
      nodeId: fileInput.nodeId,
    });
    await waitFor(
      async () => {
        const count = await evaluate(
          "Number.parseInt(document.getElementById('document-count').textContent, 10) || 0"
        );
        return count > initialDocumentCount;
      },
      "file upload"
    );
    const uploadMessage = await evaluate(
      "document.getElementById('upload-message').textContent"
    );

    await setViewport(390, 844, true);
    await delay(250);
    const mobileDashboardOverflow = await evaluate(
      "document.documentElement.scrollWidth > window.innerWidth"
    );
    const mobileTabs = await evaluate(`
      Array.from(document.querySelectorAll(".tab")).map((tab) => {
        const rect = tab.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: Math.round(rect.top) };
      })
    `);
    const mobileTabsClipped = mobileTabs.some(
      (tab) => tab.left < -0.5 || tab.right > 390.5
    );
    const mobileCardsActive = await evaluate(`
      getComputedStyle(document.querySelector(".cards-on-mobile thead")).display === "none"
    `);
    const mobilePanels = [];
    for (const tabName of ["library", "summary", "rag", "screening", "export", "model"]) {
      await evaluate(
        `document.querySelector('[data-tab="${tabName}"]').click()`
      );
      await delay(50);
      mobilePanels.push({
        id: tabName,
        active:
          (await evaluate("document.querySelector('.panel.active')?.id")) ===
          tabName,
        overflow: await evaluate(
          "document.documentElement.scrollWidth > window.innerWidth"
        ),
      });
    }
    await evaluate(`document.querySelector('[data-tab="library"]').click()`);
    await delay(50);
    const mobileDashboard = await screenshot("paper-dashboard-mobile.png");

    const report = {
      loginTitle,
      dashboardTitle,
      classroomImportMessage,
      uploadMessage,
      mobileLoginOverflow,
      mobileDashboardOverflow,
      mobileTabsClipped,
      mobileTabRows: new Set(mobileTabs.map((tab) => tab.top)).size,
      mobileCardsActive,
      mobilePanels,
      browserErrors,
      screenshots: {
        desktopLogin,
        mobileLogin,
        desktopDashboard,
        desktopModel,
        mobileDashboard,
      },
      personalModelCard,
      modelBadge,
    };
    if (
      !personalModelCard?.includes("browser-smoke-model")
      || !modelBadge?.includes("browser-smoke-model")
    ) {
      throw new Error(`Personal model UI check failed: ${JSON.stringify(report)}`);
    }
    if (mobileLoginOverflow || mobileDashboardOverflow) {
      throw new Error(`Horizontal overflow detected: ${JSON.stringify(report)}`);
    }
    if (mobileTabsClipped || !mobileCardsActive) {
      throw new Error(`Mobile layout check failed: ${JSON.stringify(report)}`);
    }
    if (
      mobilePanels.some(
        (panel) => !panel.active || panel.overflow
      )
    ) {
      throw new Error(`Mobile panel check failed: ${JSON.stringify(report)}`);
    }
    console.log(JSON.stringify(report, null, 2));
    socket.close();
  } finally {
    chrome.kill();
    await delay(300);
    await rm(profileDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
