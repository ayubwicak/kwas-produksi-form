import { NextRequest } from "next/server";
import { bridge } from "../bridge";

export const dynamic = "force-dynamic";

async function handle(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  return bridge(request, path.join("/"));
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
