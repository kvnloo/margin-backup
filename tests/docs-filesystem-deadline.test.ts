/**
 * The public docs shell must honor its execution deadline. A visitor-supplied
 * awk program runs inside the documentation server, so a program that outlives
 * that deadline stalls every other reader on the process.
 */
import {
    Client,
    StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { afterAll, expect, test, vi } from "vitest"
import { z } from "zod"
import { queryDocsFilesystem } from "@/lib/docs-filesystem"
import type { DocsContext } from "@/lib/source"
import * as source from "@/lib/source"
import { handleMcp } from "@/routes/api/mcp"

await import("just-bash")

/** The deadline queryDocsFilesystem passes to the in-process shell. */
const DEADLINE_MS = 5_000
/** Room for scheduling around that deadline. Still far below a nested loop
 * that the per-loop cap allows to finish. */
const BOUND_MS = DEADLINE_MS + 3_000
/** Work a completed probe is scaled toward, so the attack outlives the bound
 * wherever the per-loop cap still lets it run. */
const TARGET_MS = 16_000
/** Under the hardened per-loop iteration cap, so each loop is legal on its own. */
const PER_LOOP_CAP = 9_000

const shellResultSchema = z.object({
    stdout: z.string(),
    stderr: z.string(),
    exitCode: z.number(),
})

function isDocsContext(value: unknown): value is DocsContext {
    if (typeof value !== "object" || value === null) return false
    if (
        !("activeVersion" in value) ||
        typeof value.activeVersion !== "function"
    )
        return false
    if (!("versionSources" in value) || !(value.versionSources instanceof Map))
        return false
    if (
        !("site" in value) ||
        typeof value.site !== "object" ||
        value.site === null
    )
        return false
    if (!("versionId" in value)) return false
    return true
}

/** An empty published site. Page bodies are never read: the awk program is
 * self-contained, and versionId null skips the OpenAPI and skill queries. */
function publicDocsContext(): DocsContext {
    const pages = {
        getPages: () => [],
        getPageTree: () => ({ name: "Docs", children: [] }),
        getNodePage: () => undefined,
    }
    const value = {
        themeTokens: {},
        siteCss: "",
        siteCssHash: null,
        seo: {
            indexing: "navigable",
            trailingSlash: false,
            metatags: {},
            ogDefaults: {},
            titleTemplate: "{page} – {site}",
            headMeta: [],
        },
        redirects: [],
        integrations: { enabled: {}, ignored: {} },
        config: null,
        layoutPreset: "neutral",
        versionsManifest: [],
        localesManifest: [],
        siteId: "public-docs",
        site: {
            id: "public-docs",
            slug: "docs",
            name: "Docs",
            description: "",
            repo: null,
            analyticsEnabled: false,
            webmcpEnabled: false,
        },
        identity: { name: "Docs", description: "" },
        versionSelector: "current",
        versionId: null,
        preview: false,
        source: pages,
        searchSource: pages,
        allPages: [],
        tabSource: () => null,
        versionSources: new Map([["", pages]]),
        versionSearchSources: new Map([["", pages]]),
        activeVersion: () => null,
        activeLocale: null,
    }
    if (!isDocsContext(value)) throw new Error("empty docs context")
    return value
}

const ctx = publicDocsContext()

function awkProgram(iterations: number, depth: number): string {
    let body = "x++"
    for (let index = 0; index < depth; index++) {
        const name = "ijkm"[index] ?? "n"
        body = `for(${name}=0;${name}<${iterations};${name}++) ${body}`
    }
    return `awk 'BEGIN { ${body}; print "done" }'`
}

interface ShellRun {
    stdout: string
    stderr: string
    exitCode: number
    elapsed: number
    /** When the process could next service another reader. Equals `elapsed`
     * when nothing else ran until the command returned. */
    serviceDelay: number
}

async function runCommand(command: string): Promise<ShellRun> {
    const started = performance.now()
    let servicedAt: number | undefined
    const timer = setTimeout(() => {
        servicedAt = performance.now()
    }, 0)
    const result = await queryDocsFilesystem(ctx, [], command, {})
    const finished = performance.now()
    clearTimeout(timer)
    return {
        ...result,
        elapsed: finished - started,
        serviceDelay: (servicedAt ?? finished) - started,
    }
}

function expectWithinDeadline(run: ShellRun): void {
    expect(run.serviceDelay).toBeLessThan(BOUND_MS)
    expect(run.elapsed).toBeLessThan(BOUND_MS)
}

test("a visitor awk program cannot stall the docs shell past its deadline", async () => {
    const warmup = await runCommand("printf ready")
    expect(warmup.stdout).toContain("ready")

    const probe = await runCommand(awkProgram(600, 2))
    if (
        probe.elapsed >= BOUND_MS ||
        probe.serviceDelay >= BOUND_MS ||
        !probe.stdout.includes("done")
    ) {
        expectWithinDeadline(probe)
        return
    }

    const scale = TARGET_MS / probe.elapsed
    const probeOps = 600 ** 2
    const targetOps = probeOps * scale
    const wide = Math.ceil(Math.sqrt(targetOps))
    const iterations =
        wide <= PER_LOOP_CAP
            ? wide
            : Math.min(PER_LOOP_CAP, Math.ceil(Math.cbrt(targetOps)))
    const depth = wide <= PER_LOOP_CAP ? 2 : 3
    const attack = await runCommand(awkProgram(iterations, depth))
    expectWithinDeadline(attack)
}, 60_000)

const toolResultSchema = z.object({
    structuredContent: shellResultSchema.optional(),
    content: z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .optional(),
    isError: z.boolean().optional(),
})

function toolOutput(value: unknown): { stdout: string; exitCode: number } {
    const parsed = toolResultSchema.parse(value)
    if (parsed.structuredContent)
        return {
            stdout: parsed.structuredContent.stdout,
            exitCode: parsed.structuredContent.exitCode,
        }
    const text = parsed.content?.find((part) => part.type === "text")?.text
    if (text) {
        const body = shellResultSchema.safeParse(JSON.parse(text))
        if (body.success)
            return { stdout: body.data.stdout, exitCode: body.data.exitCode }
    }
    return { stdout: "", exitCode: parsed.isError ? 1 : 0 }
}

test("query_docs_filesystem accepts an unauthenticated command over HTTP", async () => {
    vi.spyOn(source, "resolveSiteVersion").mockImplementation(() =>
        Promise.resolve(ctx),
    )
    vi.spyOn(source, "resolveDocsContext").mockImplementation(() =>
        Promise.resolve(ctx),
    )
    const client = new Client({
        name: "docs-filesystem-deadline",
        version: "1.0.0",
    })
    const transport = new StreamableHTTPClientTransport(
        new URL("https://docs.test.invalid/api/mcp"),
        {
            fetch: (input, init) => {
                const request = new Request(input, init)
                if (request.headers.has("authorization"))
                    return Promise.reject(new Error("test sent a credential"))
                return handleMcp(request)
            },
        },
    )
    try {
        await client.connect(transport)
        const output = toolOutput(
            await client.callTool({
                name: "query_docs_filesystem",
                arguments: { command: "printf ready" },
            }),
        )
        expect(output.exitCode).toBe(0)
        expect(output.stdout).toContain("ready")
    } finally {
        await client.close()
    }
}, 30_000)

afterAll(() => {
    vi.restoreAllMocks()
})
