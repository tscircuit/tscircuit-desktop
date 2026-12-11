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
  page.on("pageerror", (error) => console.error("Preview browser error:", error.message))
  page.on("console", (message) => {
    if (message.type() === "error") console.error("Preview console error:", message.text())
  })
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/tscircuit-viewer/runframe.min.js") {
      console.log("Viewer script response:", response.status(), response.headers()["cache-control"])
    }
  })
  page.on("requestfailed", (request) => {
    console.error("Preview request failed:", new URL(request.url()).pathname, request.failure()?.errorText)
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

    await page.getByTestId("timeline-tooltip-trigger").hover()
    await page.getByText("Needs 2 different builds", { exact: true }).waitFor()
    const tooltip = page.locator('[data-slot="tooltip-popup"]').filter({ hasText: "Needs 2 different builds" })
    console.log("Toolbar tooltip bounds:", await tooltip.boundingBox())
    await page.screenshot({ path: join(screenshots, "01a-toolbar-tooltip.png"), animations: "disabled" })
    const hintBounds = await tooltip.boundingBox()
    const triggerBounds = await page.getByTestId("timeline-tooltip-trigger").boundingBox()
    if (!hintBounds || !triggerBounds) throw new Error("The toolbar tooltip is not visible.")
    const left = Math.max(0, Math.min(hintBounds.x, triggerBounds.x) - 8)
    const top = Math.max(0, Math.min(hintBounds.y, triggerBounds.y) - 8)
    const clip = {
      x: left,
      y: top,
      width: Math.max(hintBounds.x + hintBounds.width, triggerBounds.x + triggerBounds.width) + 8 - left,
      height: Math.max(hintBounds.y + hintBounds.height, triggerBounds.y + triggerBounds.height) + 8 - top,
    }
    await page.screenshot({ path: join(screenshots, "01b-tooltip-detail.png"), clip, animations: "disabled" })
    await page.emulateMedia({ colorScheme: "dark" })
    await page.screenshot({ path: join(screenshots, "01c-tooltip-dark.png"), clip, animations: "disabled" })
    await page.emulateMedia({ colorScheme: null })
    await schematic.hover()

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
    const estimate = page.getByRole("button", { name: /^CircuitHub.*assembled/ }).first()
    if (await estimate.isVisible().catch(() => false)) await estimate.click().catch(() => {})
    console.error("Preview capture failed. Visible page:", await page.locator("body").innerText().catch(() => "(unavailable)"))
    await page.screenshot({ path: join(screenshots, "capture-failed.png") }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
}
