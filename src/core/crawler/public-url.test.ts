import { afterEach, expect, it, vi } from "vitest"
import { EventEmitter } from "node:events"
import { IncomingMessage } from "node:http"
import type { ClientRequest } from "node:http"
import { Socket } from "node:net"
import { request } from "node:https"
import { fetchPublicText, isPublicIp, publicTargetUrl, validatePublicUrl } from "./public-url.ts"

const dns = vi.hoisted(() => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }))
vi.mock("node:dns/promises", () => dns)
vi.mock("node:https", () => ({ request: vi.fn() }))

afterEach(() => vi.clearAllMocks())
it.each(["127.0.0.1", "10.0.0.1", "100.64.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "2001:db8::1", "2002:7f00:1::"])("blocks non-public address %s", ip => {
    expect(isPublicIp(ip)).toBe(false)
})
it.each(["http://127.1/", "http://2130706433/", "http://[::1]/", "file:///etc/passwd", "https://user:pass@example.org", "https://example.org:5432", "http://host.local", "http://localhost"])("rejects unsafe target %s", url => {
    expect(() => publicTargetUrl(url)).toThrow()
})
it("accepts public IPs and checks excluded domain boundaries", () => {
    expect(isPublicIp("8.8.8.8")).toBe(true)
    expect(isPublicIp("2606:4700:4700::1111")).toBe(true)
    expect(() => publicTargetUrl("https://sub.example.org", ["example.org"])).toThrow()
    expect(publicTargetUrl("https://notexample.org", ["example.org"]).hostname).toBe("notexample.org")
})
it("rejects mixed public/private DNS answers", async () => {
    dns.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }])
    await expect(validatePublicUrl("https://example.org")).rejects.toThrow(/exclusively public/)
    expect(request).not.toHaveBeenCalled()
})
it("pins validated DNS to the connection and refuses arbitrary redirects", async () => {
    const requestMock = vi.mocked(request)
    requestMock.mockImplementationOnce((_url, options, listener) => {
        // Exercise the actual network lookup callback without opening a socket.
        if (typeof options !== "object" || !options.lookup || !listener) throw new Error("Missing pinned connection")
        const pinned = vi.fn()
        options.lookup("example.org", {}, pinned)
        expect(pinned).toHaveBeenCalledWith(null, "93.184.216.34", 4)
        options.lookup("example.org", { all: true }, pinned)
        expect(pinned).toHaveBeenCalledWith(null, [{ address: "93.184.216.34", family: 4 }], 4)
        const response = new IncomingMessage(new Socket())
        response.statusCode = 302
        response.headers = { location: "http://127.0.0.1/private" }
        const outgoing = Object.assign(new EventEmitter(), { end: () => listener(response) })
        return outgoing as ClientRequest
    })
    await expect(fetchPublicText("https://example.org")).rejects.toThrow(/redirects are disabled/)
    expect(requestMock).toHaveBeenCalledTimes(1)
})
