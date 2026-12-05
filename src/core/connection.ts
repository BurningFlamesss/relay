import { serverEnv } from "#/env/server.ts";
import { Redis } from "ioredis";
import { getUtilityConnection } from "./redis";

export const connection = getUtilityConnection()

export const createSubscriber = () => {
    const subscriber = new Redis(serverEnv.REDIS_CONNECTION_STRING, {
        maxRetriesPerRequest: 1,
        connectTimeout: 10_000,
        retryStrategy: (times) => times > 10 ? null : Math.min(times * 200, 3000),
    })
    subscriber.on("error", (error) => console.error("[REDIS:subscriber]", error.message))
    return subscriber
}
