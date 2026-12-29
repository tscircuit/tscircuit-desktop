import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { chromium } from "../.t3code/apps/web/node_modules/playwright/index.mjs"

export async function captureReviewPreview({
  url,
  screenshots,
  threadTitle,
  landingPath,
}: {
  url: string
  screenshots: string
  threadTitle: string
  landingPath: string
}) {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const started = Date.now()
  const diagnostics: { elapsedMs: number; kind: string; detail: unknown }[] = []
  const frameIds = new Map<ReturnType<typeof page.mainFrame>, number>()
  const frameId = (frame: ReturnType<typeof page.mainFrame>): number => {
    const known = frameIds.get(frame)
    if (known !== undefined) return known
    const id = frameIds.size
    frameIds.set(frame, id)
    return id
  }
  const record = (kind: string, detail: unknown) =>
    diagnostics.push({ elapsedMs: Date.now() - started, kind, detail })
  const resourceUrl = (address: string) => {
    try {
      const url = new URL(address)
      url.username = ""
      url.password = ""
      url.search = ""
      url.hash = ""
      return url.href
    } catch {
      return address
    }
  }
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()) || message.text().startsWith("[viewer-message]"))
      record(`console.${message.type()}`, {
        text: message.text(),
        url: resourceUrl(message.location().url),
      })
  })
  page.on("pageerror", (error) => record("pageerror", error.stack ?? error.message))
  page.on("requestfailed", (request) => {
    let frame: number | undefined
    try { frame = frameId(request.frame()) } catch { /* Workers have no frame. */ }
    record("requestfailed", {
      frame,
      url: resourceUrl(request.url()),
      resourceType: request.resourceType(),
      error: request.failure()?.errorText,
    })
  })
  page.on("response", (response) => {
    if (/\/tscircuit-viewer\/(?:runframe\.min|viewer-assets)\.js(?:\?|$)/.test(response.url())) {
      const headers = response.headers()
      record("viewer-resource", {
        frame: frameId(response.request().frame()),
        url: resourceUrl(response.url()),
        status: response.status(),
        cacheControl: headers["cache-control"],
        contentEncoding: headers["content-encoding"],
        contentLength: headers["content-length"],
      })
    }
    if (response.status() >= 400)
      record("http-error", { url: resourceUrl(response.url()), status: response.status() })
  })
  page.on("framenavigated", (frame) => record("framenavigated", {
    frame: frameId(frame),
    url: resourceUrl(frame.url()),
  }))
  record("browser", browser.version())
  await page.addInitScript(() => {
    window.addEventListener("message", (event) => {
      const data = event.data
      if (data && typeof data === "object" && typeof data.runframe_type === "string")
        console.info("[viewer-message]", JSON.stringify({
          frame: window === window.top ? "app" : "viewer",
          source: Array.from(document.querySelectorAll("iframe"))
            .find((frame) => frame.contentWindow === event.source)?.title,
          type: data.runframe_type,
          capabilities: data.runframe_capabilities,
          event: data.runframe_event?.type,
        }))
    })
  })
  try {
    page.setDefaultTimeout(45_000)
    await page.goto(url).catch((error: Error) => {
      throw new Error(error.message.replaceAll(url, new URL(url).origin))
    })
    await page.locator("li[data-thread-item]", { hasText: threadTitle }).click()
    await page.getByText("This turn is a replay.", { exact: false }).waitFor()

    await page.getByRole("button", { name: "Toggle right panel" }).click()
    await page.getByLabel("Open a surface").getByRole("button", { name: /^Circuit\b/ }).click()
    const schematic = page.getByRole("button", { name: "Schematic", exact: true })
    await schematic.click()
    await page.frameLocator('iframe[title="Circuit preview"]').getByText("R1", { exact: true }).waitFor()
    await page.screenshot({ path: join(screenshots, "01-circuit-review.png"), animations: "disabled" })

    const composer = page.getByRole("textbox")
    await composer.fill("/chip")
    await composer.press("Enter")
    const dialog = page.getByRole("dialog", { name: "Add chip" })
    await dialog.waitFor()
    await page.screenshot({ path: join(screenshots, "02-add-chip.png"), animations: "disabled" })

    await dialog.getByRole("textbox", { name: /^Name/ }).fill("LM358")
    await dialog.getByRole("button", { name: /^(Add chip|Generate)$/ }).click()
    await page.getByText(/(?:add the chip LM358|generate a reusable tscircuit component for LM358)/i)
      .first().waitFor()
    await page.screenshot({ path: join(screenshots, "03-chip-request.png"), animations: "disabled" })

    await page.goto(new URL(landingPath, url).href)
    await page.getByRole("heading", { name: "Order index.tsx", exact: true }).waitFor()
    await page.getByRole("button", { name: /CircuitHub.*\$\d/ }).waitFor()
    await page.getByText("Grid Proto · Not eligible", { exact: true }).waitFor()
    await page.screenshot({ path: join(screenshots, "04-order-estimates.png"), animations: "disabled" })
    await page.getByRole("button", { name: /^CircuitHub.*assembled/ }).click()
    await page.getByRole("table", { name: "Lowest CircuitHub estimates by fabrication origin" }).waitFor()
    await page.screenshot({ path: join(screenshots, "05-estimates-by-origin.png"), animations: "disabled" })
    await page.getByRole("button", { name: "View CircuitHub estimate details", exact: true }).click()
    await page.getByRole("heading", { name: "CircuitHub estimate", exact: true }).waitFor()
    await page.getByRole("table", { name: /CircuitHub manufacturing estimates/ }).waitFor()
    await page.screenshot({ path: join(screenshots, "06-estimate-details.png"), animations: "disabled" })
    await page.getByRole("button", { name: "Get live quote", exact: true }).click()
    await page.getByRole("heading", { name: "CircuitHub quotes", exact: true }).waitFor()
    await page.screenshot({ path: join(screenshots, "07-circuithub-quotes.png"), animations: "disabled" })
  } catch (error) {
    record("frames-at-failure", await Promise.all(page.frames().map(async (frame) => ({
      frame: frameId(frame),
      url: resourceUrl(frame.url()),
      title: await frame.title().catch(() => "(unavailable)"),
      ownerTitle: await frame.frameElement().then((element) => element.getAttribute("title"))
        .catch(() => null),
      readyState: await frame.evaluate(() => document.readyState).catch(() => "(unavailable)"),
    }))))
    console.error("Preview browser diagnostics:", JSON.stringify(diagnostics, null, 2))
    const estimate = page.getByRole("button", { name: /^CircuitHub.*assembled/ }).first()
    if (await estimate.isVisible().catch(() => false)) await estimate.click().catch(() => {})
    console.error("Preview capture failed. Visible page:", await page.locator("body").innerText().catch(() => "(unavailable)"))
    await page.screenshot({ path: join(screenshots, "capture-failed.png") }).catch(() => {})
    throw error
  } finally {
    await writeFile(join(screenshots, "browser-diagnostics.json"), JSON.stringify(diagnostics, null, 2))
      .catch((error) => console.error("Could not save browser diagnostics:", error))
    await browser.close()
  }
}
