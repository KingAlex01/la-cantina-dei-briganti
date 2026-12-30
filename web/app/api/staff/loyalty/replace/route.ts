import { staffPost } from "../../../../../lib/loyalty/server";
export function POST(request: Request) { return staffPost(request, "replace"); }
