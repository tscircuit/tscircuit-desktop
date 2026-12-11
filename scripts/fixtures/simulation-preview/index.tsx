export default function SwitchSimulation() {
  return (
    <board schMaxTraceDistance={10} routingDisabled>
      <voltagesource name="V1" voltage="5V" />
      <switch name="SW1" spst footprint="smdpushbutton" simSwitchFrequency="1kHz" />
      <trace from=".V1 > .terminal1" to=".SW1 > .pin1" />
      <resistor
        name="R1"
        resistance="1k"
        footprint="0402"
        connections={{ pin1: ".SW1 > .pin2", pin2: ".V1 > .terminal2" }}
      />
      <voltageprobe name="VOUT" connectsTo=".R1 > .pin1" />
      <analogsimulation duration="4ms" timePerStep="10us" />
    </board>
  )
}
