import { productApi } from "@/lib/product/api";
export const dynamic = "force-dynamic";
function handle(req: Request) {
  if (!new URL(req.url).pathname.startsWith("/api/v2/"))
    return Response.json(
      {
        error:
          "The shared-code prototype API is retired. Use individual accounts.",
      },
      { status: 410 },
    );
  return productApi(req);
}
export const GET = handle;
export const POST = handle;
export const DELETE = handle;
