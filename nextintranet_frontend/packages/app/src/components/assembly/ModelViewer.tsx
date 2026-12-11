import { useEffect, useRef, useState } from "react"
import { Box, Maximize2, RotateCcw } from "lucide-react"

import { cn } from "@/lib/utils"

export const MODEL_EXTENSIONS = ["stl", "3mf", "obj", "glb", "gltf"]

export function isModelFile(name: string | null | undefined): boolean {
  const ext = (name || "").split(".").pop()?.toLowerCase() || ""
  return MODEL_EXTENSIONS.includes(ext)
}

type ModelViewerProps = {
  url: string
  /** File name; its extension picks the loader. */
  name: string
  caption?: string
  className?: string
}

/**
 * Interactive 3D preview of an STL, 3MF, OBJ or glTF/GLB file: drag to rotate, scroll to
 * zoom, right-drag to pan. three.js is loaded on first use, so pages without a model
 * do not pay for it.
 */
export function ModelViewer({ url, name, caption, className }: ModelViewerProps) {
  const frameRef = useRef<HTMLSpanElement>(null)
  const canvasHostRef = useRef<HTMLSpanElement>(null)
  const resetRef = useRef<() => void>(() => {})
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState("")
  const ext = name.split(".").pop()?.toLowerCase() || ""

  useEffect(() => {
    const host = canvasHostRef.current
    if (!host) return
    let disposed = false
    let cleanup = () => {}
    setState("loading")

    ;(async () => {
      const THREE = await import("three")
      const { OrbitControls } = await import("three/addons/controls/OrbitControls.js")
      if (disposed) return

      const width = host.clientWidth || 600
      const height = host.clientHeight || 360
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(40, width / height, 0.01, 100000)
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
      renderer.setPixelRatio(window.devicePixelRatio || 1)
      renderer.setSize(width, height)
      host.appendChild(renderer.domElement)

      scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6))
      const keyLight = new THREE.DirectionalLight(0xffffff, 1.8)
      keyLight.position.set(1, 1.5, 1)
      camera.add(keyLight)
      scene.add(camera)

      const material = () =>
        new THREE.MeshStandardMaterial({ color: 0x4f8fd8, roughness: 0.55, metalness: 0.05, flatShading: false })

      let object: import("three").Object3D
      try {
        if (ext === "stl") {
          const { STLLoader } = await import("three/addons/loaders/STLLoader.js")
          const geometry = await new STLLoader().loadAsync(url)
          geometry.computeVertexNormals()
          const hasColors = Boolean(geometry.getAttribute("color"))
          object = new THREE.Mesh(
            geometry,
            hasColors ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }) : material(),
          )
          object.rotation.x = -Math.PI / 2 // slicers and CAD export Z-up
        } else if (ext === "3mf") {
          const { ThreeMFLoader } = await import("three/addons/loaders/3MFLoader.js")
          object = await new ThreeMFLoader().loadAsync(url)
          object.rotation.x = -Math.PI / 2
        } else if (ext === "obj") {
          const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js")
          object = await new OBJLoader().loadAsync(url)
          object.traverse((child) => {
            if ((child as import("three").Mesh).isMesh) (child as import("three").Mesh).material = material()
          })
        } else if (ext === "glb" || ext === "gltf") {
          const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js")
          object = (await new GLTFLoader().loadAsync(url)).scene
        } else {
          throw new Error(`Unsupported 3D format: .${ext}`)
        }
      } catch (err) {
        if (!disposed) {
          setError(err instanceof Error ? err.message : "Unable to load the model.")
          setState("error")
        }
        renderer.dispose()
        renderer.domElement.remove()
        return
      }
      if (disposed) {
        renderer.dispose()
        renderer.domElement.remove()
        return
      }

      // Center the model on the origin and frame it.
      const pivot = new THREE.Group()
      pivot.add(object)
      scene.add(pivot)
      const bounds = new THREE.Box3().setFromObject(pivot)
      const center = bounds.getCenter(new THREE.Vector3())
      object.position.sub(center)
      const size = bounds.getSize(new THREE.Vector3()).length() || 1

      const controls = new OrbitControls(camera, renderer.domElement)
      controls.enableDamping = true
      const reset = () => {
        const distance = size / (2 * Math.tan((camera.fov * Math.PI) / 360)) * 0.9
        camera.position.set(distance * 0.7, distance * 0.55, distance * 0.7)
        camera.near = size / 1000
        camera.far = size * 100
        camera.updateProjectionMatrix()
        controls.target.set(0, 0, 0)
        controls.update()
      }
      reset()
      resetRef.current = reset

      let frame = 0
      const animate = () => {
        frame = requestAnimationFrame(animate)
        controls.update()
        renderer.render(scene, camera)
      }
      animate()

      const observer = new ResizeObserver(() => {
        const w = host.clientWidth
        const h = host.clientHeight
        if (!w || !h) return
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setSize(w, h)
      })
      observer.observe(host)
      setState("ready")

      cleanup = () => {
        cancelAnimationFrame(frame)
        observer.disconnect()
        controls.dispose()
        scene.traverse((child) => {
          const mesh = child as import("three").Mesh
          if (mesh.isMesh) {
            mesh.geometry?.dispose()
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
            materials.forEach((m) => m?.dispose())
          }
        })
        renderer.dispose()
        renderer.domElement.remove()
      }
    })().catch((err) => {
      if (!disposed) {
        setError(err instanceof Error ? err.message : "Unable to show the model.")
        setState("error")
      }
    })

    return () => {
      disposed = true
      cleanup()
    }
  }, [url, ext])

  return (
    <span className={cn("my-3 block", className)}>
      <span
        ref={frameRef}
        className="relative block overflow-hidden rounded-lg border border-border bg-gradient-to-b from-muted/30 to-muted/70"
      >
        <span ref={canvasHostRef} className="block h-[360px] w-full cursor-grab active:cursor-grabbing [:fullscreen>&]:h-screen" />
        {state !== "ready" ? (
          <span className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Box className="h-4 w-4" />
            {state === "loading" ? `Loading ${name}…` : error || "Unable to load the model."}
          </span>
        ) : null}
        <span className="absolute right-2 top-2 flex gap-1">
          <button
            type="button"
            className="rounded-md border border-border bg-background/80 p-1.5 text-muted-foreground hover:text-foreground"
            title="Reset view"
            onClick={() => resetRef.current()}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="rounded-md border border-border bg-background/80 p-1.5 text-muted-foreground hover:text-foreground"
            title="Full screen"
            onClick={() => frameRef.current?.requestFullscreen?.()}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </span>
      </span>
      <span className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{caption || name}</span>
        <a href={url} download={name} className="hover:text-foreground">
          Download {ext.toUpperCase()}
        </a>
      </span>
    </span>
  )
}
