import { useEffect } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { nextIO } from "@nextintranet/core"

import { lookupScannedIdentifier } from "@/lib/resolveScannedIdentifier"
import { getScannerRouting, noteScan, scanTarget } from "@/lib/scannerRouting"

/** The only consumer of hardware scans; hands each one to the target shown in the header. */
export function HardwareScannerListener() {
  const navigate = useNavigate()
  const { pathname } = useLocation()

  useEffect(() => {
    return nextIO.on("scanner.data", (event) => {
      const text = (event.payload as { text?: string } | undefined)?.text?.trim()
      if (!text) return
      noteScan(text)
      const source = {
        stationId: event.stationId ?? null,
        agentId: event.agentId ?? null,
        deviceId: event.deviceId ?? null,
      }
      const target = scanTarget(getScannerRouting(), pathname)
      if (target.kind === "page") {
        target.handle(text, source, event)
      } else if (target.kind === "lookup") {
        void lookupScannedIdentifier(text, navigate, source)
      } else if (target.kind === "off") {
        // A station's scan may be handled, and answered, by another tab. A scanner connected to
        // this tab has nobody else to answer it.
        event.feedbackClaimed = true
        if (event.agentId.startsWith("browser:")) void nextIO.scannerFeedback(event, "bad")
      }
    })
  }, [navigate, pathname])

  return null
}
