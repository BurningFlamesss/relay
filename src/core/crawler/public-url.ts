import { lookup } from "node:dns/promises"
import { BlockList, isIP } from "node:net"
import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"

const blocked = new BlockList()
for (const [address, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
    ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
    ["192.168.0.0", 16], ["192.88.99.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24],
    ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(address, prefix, "ipv4")
const globalV6 = new BlockList()
globalV6.addSubnet("2000::", 3, "ipv6")
blocked.addSubnet("2001::", 23, "ipv6") // special-purpose (including Teredo)
blocked.addSubnet("2001:db8::", 32, "ipv6")
blocked.addSubnet("2002::", 16, "ipv6") // 6to4 embeds IPv4
blocked.addSubnet("3fff::", 20, "ipv6")

export function isPublicIp(address: string): boolean {
    const family = isIP(address)
    return family === 4 ? !blocked.check(address, "ipv4") : family === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6")
}
export function domainMatches(host: string, domain: string): boolean {
    const normalized = domain.toLowerCase().replace(/^\.+|\.+$/g, "")
    const target = host.toLowerCase().replace(/\.$/, "")
    return target === normalized || target.endsWith(`.${normalized}`)
}
export function publicTargetUrl(value: string, excludedDomains: string[] = []): URL {
    const url = new URL(value)
    const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "")
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        (url.port && !["80", "443"].includes(url.port)) || !hostname.includes(":") && !hostname.includes(".") ||
        /(^|\.)(localhost|local|internal|home|lan|test|invalid)$/.test(hostname) ||
        excludedDomains.some(domain => domainMatches(hostname, domain)) || (isIP(hostname) && !isPublicIp(hostname))) {
        throw new Error("Unsafe or excluded public target URL")
    }
    return url
}

export async function validatePublicUrl(value: string, excludedDomains: string[] = []) {
    const url = publicTargetUrl(value, excludedDomains)
    const hostname = url.hostname.replace(/^\[|\]$/g, "")
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
            lookup(hostname, { all: true, verbatim: true }),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("DNS lookup timeout")), 5000) }),
        ])
        if (!addresses.length || addresses.some(result => !isPublicIp(result.address))) throw new Error("Target DNS is not exclusively public")
        return { url, address: addresses[0].address, family: addresses[0].family }
    } finally { clearTimeout(timer) }
}

// Direct RSS/API requests pin the validated DNS address to prevent rebinding.
// Redirects are deliberately rejected (not automatically followed).
export async function fetchPublicText(value: string, options: { timeoutMs?: number; maxBytes?: number; headers?: Record<string, string>; excludedDomains?: string[] } = {}): Promise<string> {
    const { url, address, family } = await validatePublicUrl(value, options.excludedDomains)
    const signal = AbortSignal.timeout(options.timeoutMs ?? 30000)
    return new Promise((resolve, reject) => {
        const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
            agent: false, signal, headers: { ...options.headers, "Accept-Encoding": "identity" },
            lookup: (_host, options, callback) => callback(null, options.all ? [{ address, family }] : address, family),
        }, response => {
            if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
                response.destroy()
                reject(new Error(`Public fetch rejected HTTP ${response.statusCode ?? "unknown"} (redirects are disabled)`))
                return
            }
            if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
                response.destroy(); reject(new Error("Unexpected compressed response")); return
            }
            const chunks: Buffer[] = []
            let bytes = 0
            response.on("data", (chunk: Buffer) => {
                bytes += chunk.length
                if (bytes > (options.maxBytes ?? 8 * 1024 * 1024)) response.destroy(new Error("Public response exceeds size limit"))
                else chunks.push(chunk)
            })
            response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
            response.on("error", reject)
        })
        request.on("error", reject)
        request.end()
    })
}

export function decodeEntities(text: string): string {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" }
    return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity: string, key: string) => {
        if (!key.startsWith("#")) return named[key.toLowerCase()] ?? entity
        const code = key[1].toLowerCase() === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1))
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity
    })
}
