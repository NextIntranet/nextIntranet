export type DocumentationHeading = {
  level: number
  text: string
  id: string
}

export type DocumentationPage = {
  path: string
  file: string
  title: string
  description: string
  draft: boolean
  headings: DocumentationHeading[]
}

export type DocumentationManifest = {
  generatedAt: string
  pages: DocumentationPage[]
}

const manifestModules = {
  ...import.meta.glob("../../../../documentation/manifest.json", {
    import: "default",
    eager: true,
  }),
  ...import.meta.glob("../../../../../documentation/manifest.json", {
    import: "default",
    eager: true,
  }),
} as Record<string, DocumentationManifest>

export const documentationManifest: DocumentationManifest =
  Object.values(manifestModules)[0] ?? { generatedAt: "", pages: [] }

const markdownModules = {
  ...import.meta.glob("../../../../documentation/content/**/*.md", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
  ...import.meta.glob("../../../../../documentation/content/**/*.md", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
} as Record<string, string>

const imageModules = {
  ...import.meta.glob("../../../../documentation/content/**/*.webp", {
    query: "?url",
    import: "default",
    eager: true,
  }),
  ...import.meta.glob("../../../../../documentation/content/**/*.webp", {
    query: "?url",
    import: "default",
    eager: true,
  }),
} as Record<string, string>

function filePathFromDocPath(docPath: string) {
  if (!docPath) {
    return "index.md"
  }
  return `${docPath}.md`
}

function moduleKeyForFile(filePath: string) {
  const normalized = filePath.replace(/\\/g, "/")
  const suffix = `/documentation/content/${normalized}`
  const entry = Object.keys(markdownModules).find((key) => key.replace(/\\/g, "/").endsWith(suffix))
  return entry ?? null
}

/**
 * Splits the YAML front matter from the Markdown body. gray-matter cannot do it here:
 * it needs Node's Buffer, which a browser does not have, and took the whole app down.
 */
function splitFrontMatter(raw: string): { data: Record<string, string>; content: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!match) {
    return { data: {}, content: raw }
  }
  const data: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z_]+):\s*(.*)$/.exec(line)
    if (pair) {
      data[pair[1]] = pair[2].replace(/^["']|["']$/g, "")
    }
  }
  return { data, content: raw.slice(match[0].length) }
}

export function getDocumentationPage(docPath: string) {
  const normalizedPath = docPath.replace(/^\/+|\/+$/g, "")
  const filePath = filePathFromDocPath(normalizedPath)
  const moduleKey = moduleKeyForFile(filePath)
  if (!moduleKey) {
    return null
  }

  const raw = markdownModules[moduleKey]
  const parsed = splitFrontMatter(raw)
  const meta =
    documentationManifest.pages.find((page) => page.path === normalizedPath) ?? null

  return {
    path: normalizedPath,
    title: meta?.title ?? parsed.data.title ?? normalizedPath,
    description: meta?.description ?? parsed.data.description ?? "",
    content: parsed.content,
    headings: meta?.headings ?? [],
  }
}

/** Resolves a link written relative to a page's file ("../settings/hardware.md#stations"); null for other links. */
function resolveRelativeToPage(docPath: string, href: string): { file: string; hash?: string } | null {
  if (!href || /^([a-z][a-z\d+.-]*:|\/|#)/i.test(href)) {
    return null
  }
  const url = new URL(href, `http://docs/${filePathFromDocPath(docPath)}`)
  return {
    file: decodeURIComponent(url.pathname.slice(1)),
    hash: url.hash ? decodeURIComponent(url.hash.slice(1)) : undefined,
  }
}

export function resolveDocumentationLink(docPath: string, href: string): { page: string; hash?: string } | null {
  const target = resolveRelativeToPage(docPath, href)
  if (!target?.file.endsWith(".md")) {
    return null
  }
  return { page: target.file.replace(/(^|\/)index\.md$|\.md$/, ""), hash: target.hash }
}

export function resolveDocumentationImage(docPath: string, src: string): string | null {
  const target = resolveRelativeToPage(docPath, src)
  if (!target) {
    return null
  }
  const suffix = `/documentation/content/${target.file}`
  const key = Object.keys(imageModules).find((item) => item.endsWith(suffix))
  return key ? imageModules[key] : null
}

export function getDefaultDocumentationPath() {
  return "guide/getting-started"
}

export type DocPagePath = DocumentationPage["path"]

export function buildDocumentationHref(page: string, hash?: string) {
  const normalizedPage = page.replace(/^\/+|\/+$/g, "")
  const base = normalizedPage ? `/docs/${normalizedPage}` : "/docs"
  return hash ? `${base}#${hash}` : base
}

export const publicDocsBaseUrl =
  (import.meta.env.VITE_PUBLIC_DOCS_URL as string | undefined)?.replace(/\/$/, "") ||
  "https://nextintranet.github.io/nextIntranet"

export function buildPublicDocumentationHref(page: string, hash?: string) {
  const normalizedPage = page.replace(/^\/+|\/+$/g, "")
  const base = normalizedPage ? `${publicDocsBaseUrl}/${normalizedPage}/` : `${publicDocsBaseUrl}/`
  return hash ? `${base}#${hash}` : base
}

export function parseDocumentationHref(href: string): { page: string; hash?: string } | null {
  if (href.endsWith(".md")) {
    const page = href.replace(/\.md$/, "").replace(/^\/?/, "")
    return { page }
  }
  if (href.startsWith("/docs")) {
    const withoutPrefix = href.replace(/^\/docs\/?/, "")
    const [pathPart, hashPart] = withoutPrefix.split("#")
    return {
      page: pathPart.replace(/^\/+|\/+$/g, ""),
      hash: hashPart ? decodeURIComponent(hashPart) : undefined,
    }
  }
  return null
}

export function scrollDocumentationToHash(hash: string, root?: HTMLElement | null) {
  if (!hash) {
    return
  }
  const id = decodeURIComponent(hash.replace(/^#/, ""))
  const target = root?.querySelector(`#${CSS.escape(id)}`) ?? document.getElementById(id)
  if (target) {
    target.scrollIntoView({ behavior: "smooth", block: "start" })
  }
}

type NavSection = {
  label: string
  pages: DocumentationPage[]
}

export function getDocumentationNavSections(): NavSection[] {
  const sections: NavSection[] = [
    { label: "Home", pages: [] },
    { label: "Product", pages: [] },
    { label: "Documentation", pages: [] },
    { label: "Developer", pages: [] },
  ]

  for (const page of documentationManifest.pages) {
    if (!page.path) {
      sections[0].pages.push(page)
      continue
    }
    if (page.path.startsWith("product/")) {
      sections[1].pages.push(page)
      continue
    }
    if (page.path.startsWith("developer/")) {
      sections[3].pages.push(page)
      continue
    }
    sections[2].pages.push(page)
  }

  return sections.filter((section) => section.pages.length > 0)
}
