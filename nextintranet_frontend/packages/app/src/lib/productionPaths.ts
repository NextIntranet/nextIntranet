/** Frontend routes of production. PCB assembly (products, BOM series) and the Markdown
 *  assembly guides are two separate pages under /production. */
export const PCB_ASSEMBLY_ROOT = "/production/pcb-assembly"
export const ASSEMBLY_GUIDE_ROOT = "/production/assembly-guide"

export const productPath = (productId: string) => `${PCB_ASSEMBLY_ROOT}/${productId}`
export const bomPath = (bomId: string, tab?: string) =>
  `${PCB_ASSEMBLY_ROOT}/bom/${bomId}${tab ? `/${tab}` : ""}`
export const guidePath = (guideId: string) => `${ASSEMBLY_GUIDE_ROOT}/${guideId}`
export const buildPath = (runId: string) => `${ASSEMBLY_GUIDE_ROOT}/build/${runId}`
/** The assembly guides page, optionally filtered to one product. */
export const guideListPath = (productId?: string | null) =>
  productId ? `${ASSEMBLY_GUIDE_ROOT}?product=${productId}` : ASSEMBLY_GUIDE_ROOT
