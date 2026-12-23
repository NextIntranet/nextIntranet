import { useSyncExternalStore } from "react"
import { nextIO, type AgentConfig } from "@nextintranet/core"

const subscribe = (listener: () => void) => nextIO.onDevices(listener)

/** Print and scanner settings of a station, from its configuration file; updates when it connects. */
export function useStationConfig(agentId: string): AgentConfig | undefined {
  return useSyncExternalStore(subscribe, () => nextIO.getDevices()).find((device) => device.id === agentId)?.config
}
