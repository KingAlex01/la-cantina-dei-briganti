export default function loyaltyRateLimit(_request, context) {
  return context.next();
}

export const config = {
  path: "/api/public/loyalty",
  method: "POST",
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
