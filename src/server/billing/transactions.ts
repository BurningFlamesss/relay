import type { CreditTransaction } from "#/generated/prisma/client.ts";

type Transactions = Array<Pick<CreditTransaction, "id" | "amount" | "type" | "description" | "createdAt">>


export async function getRecentTransaction(userId: string): Promise<Transactions> {
    const { prisma } = await import("#/db.ts")
    const { cacheGet, cacheSet } = await import("#/lib/cache")

    const cacheKey = `transaction:${userId}`

    try {
        const cached = await cacheGet(cacheKey)
        if (cached) {
            const transactions: Transactions = JSON.parse(cached)
            return transactions.map(transaction => ({ ...transaction, createdAt: new Date(transaction.createdAt) }))
        }
    } catch (error) {

    }

    const transactions = await prisma.creditTransaction.findMany({
        where: {
            userId
        },
        take: 20,
        skip: 0,
        orderBy: {
            createdAt: "desc"
        },
        select: {
            id: true,
            amount: true,
            type: true,
            description: true,
            createdAt: true
        }
    })

    try {
        await cacheSet(cacheKey, JSON.stringify(transactions), 5)
    } catch (error) {

    }

    return transactions
}