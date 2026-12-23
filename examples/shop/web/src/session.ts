/** The users and the orders of the shop, which a real one keeps in its database. */
const sessions = new Map([["s_1", { id: "u_1", email: "ada@example.com" }]]);
const orders = new Map([["o_1", { userId: "u_1", total: 4200 }]]);

const SESSION = /(?:^|;\s*)session=(?<id>[^;]+)/u;

/** The user of a request, by the cookie of the session. */
export const userOf = async (request: Request) => {
  const id = SESSION.exec(request.headers.get("cookie") ?? "")?.groups?.id;
  return id === undefined ? undefined : sessions.get(id);
};

export const orderOf = async (orderId: string) => orders.get(orderId);
