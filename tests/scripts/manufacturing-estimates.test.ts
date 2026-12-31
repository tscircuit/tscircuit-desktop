import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

const directory = resolve(import.meta.dirname, "../../overlay/apps/web/public/tscircuit-viewer")
interface Reply {
  ok: boolean
  error_message?: string
  files?: Record<string, string>
  estimate?: { quantity: number; placements: number; offers: { total: number; perBoard: number }[]; gridProto: { eligible: boolean } }
  quote?: { excluded_designators: string[] }
}
const board = [
  { type: "pcb_board", width: 30, height: 20, num_layers: 2 },
  { type: "source_component", source_component_id: "source", name: "R1", ftype: "simple_resistor", resistance: 1000 },
  { type: "pcb_component", pcb_component_id: "pcb", source_component_id: "source", layer: "top", width: 1.6, height: 0.8 },
  ...[0, 1].map((x) => ({ type: "pcb_smtpad", pcb_component_id: "pcb", shape: "rect", x, y: 0, width: 0.6, height: 0.5 })),
]

async function request(kind: string, circuitJson: unknown[], modules: Record<string, unknown> = {}) {
  const received = Promise.withResolvers<Reply>()
  const calls: Record<string, unknown>[] = []
  let handler: ((event: unknown) => void) | undefined
  const parent = { postMessage: received.resolve }
  const context = createContext({
    self: {},
    window: { parent, addEventListener: (_name: string, callback: typeof handler) => { handler = callback } },
    tscircuitDynamicModules: { ...modules, "@tscircuit/circuit-json-to-jlcpcb-quote": {
      convertCircuitJsonToJlcpcbQuote: async (options: Record<string, unknown>) => {
        calls.push(options)
        return { order: { quantity: options.quantity, assembledQuantity: options.assembledQuantity ?? 0 },
          summary: { grandTotal: { total: 57.41 }, rows: [] },
          excludedBomLines: [{ line: { designators: ["U1"] } }], warnings: ["Unpriced part"] }
      },
    } },
  })
  runInContext(readFileSync(resolve(directory, "circuithub-estimate.js"), "utf8"), context)
  const html = readFileSync(resolve(directory, "frame.html"), "utf8")
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .find((match) => match[1]!.includes('const REQUEST_TYPE = "get_order_output"'))?.[1]
  assert.ok(script)
  runInContext(script, context)
  assert.ok(handler)
  handler({ source: parent, origin: "null", data: { tscircuit_desktop_type: "get_order_output",
    request_id: "estimate", kind, circuit_json_text: JSON.stringify(circuitJson) } })
  return { response: await received.promise, calls }
}

test("the viewer uses the CLI estimator offline for five assembled boards", async () => {
  const { response } = await request("circuithub_estimate", board)
  assert.equal(response.ok, true)
  assert.ok(response.estimate)
  assert.equal(response.estimate.quantity, 5)
  assert.equal(response.estimate.placements, 1)
  assert.equal(response.estimate.offers.length, 7)
  assert.equal(response.estimate.gridProto.eligible, true)
  assert.ok(response.estimate.offers.every((offer: { total: number; perBoard: number }) =>
    Number.isFinite(offer.total) && Math.abs(offer.total / 5 - offer.perBoard) < 0.01))
  const noBoard = await request("circuithub_estimate", [{ type: "source_component" }])
  assert.equal(noBoard.response.ok, false)
  assert.match(noBoard.response.error_message ?? "", /no PCB board/)
})

test("JLCPCB explicitly prices five assembled boards and preserves excluded-part warnings", async () => {
  const { response, calls } = await request("jlcpcb_quote", board)
  assert.equal(response.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.quantity, 5)
  assert.equal(calls[0]!.assembledQuantity, 5)
  assert.equal(calls[0]!.assembly, "auto")
  assert.equal(calls[0]!.unresolvedParts, "exclude")
  assert.ok(response.quote)
  assert.deepEqual(Array.from(response.quote.excluded_designators), ["U1"])
  const bare = await request("jlcpcb_quote", [board[0]!])
  assert.equal(bare.calls[0]!.assembly, "none")
  assert.equal(bare.calls[0]!.assembledQuantity, undefined)
})

for (const kind of ["kicad_project", "circuithub_project"]) {
  test(kind + " includes child schematics and indexes the exported sheets", async () => {
    // The scripts suite runs without the app's dependencies. Mirror the converter's
    // separate root-only and multi-file APIs, including a child named like the project.
    const converter = {
      CircuitJsonToKicadSchConverter: class {
        schematicSheetPlan = { rootUuid: "plan-root", children: [{ sheetNodeUuid: "power" }] }
        runUntilFinished() {}
        getOutput() { return { uuid: { value: "written-root" } } }
        getOutputString() { return "root" }
        getOutputFiles({ schematicFilename }: { schematicFilename: string }) {
          return [
            { filename: schematicFilename, content: "root" },
            { filename: "circuit_2.kicad_sch", content: "power sheet" },
          ]
        }
      },
      CircuitJsonToKicadPcbConverter: class {
        runUntilFinished() {}
        getOutputString() { return "pcb" }
      },
      CircuitJsonToKicadProConverter: class {
        options: unknown
        constructor(_input: unknown, options: unknown) { this.options = options }
        runUntilFinished() {}
        getOutputString() { return JSON.stringify(this.options) }
      },
    }
    const { response } = await request(kind, board, { "circuit-json-to-kicad": converter })
    assert.equal(response.ok, true, response.error_message)
    assert.ok(response.files)
    assert.equal(response.files["circuit.kicad_sch"], "root")
    assert.equal(response.files["circuit_2.kicad_sch"], "power sheet")
    assert.equal(response.files["circuit.kicad_pcb"], "pcb")
    const project = JSON.parse(response.files["circuit.kicad_pro"]!)
    assert.equal(project.schematicFilename, "circuit.kicad_sch")
    assert.equal(project.pcbFilename, "circuit.kicad_pcb")
    assert.deepEqual(project.schematicSheetPlan, {
      rootUuid: "written-root",
      children: [{ sheetNodeUuid: "power" }],
    })
  })
}
