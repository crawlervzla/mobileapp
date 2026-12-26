import { resolve } from "node:path";
import { createApp, loadApi, loadAssets } from "./app.ts";

const server = createApp(loadAssets(resolve("dist")), await loadApi(resolve("api")));
const port = Number(process.env.PORT ?? 8080);

server.listen(port, () => console.log(`Mobileapp escucha en el puerto ${port}`));

// Cloud Run avisa con SIGTERM antes de apagar una instancia.
process.on("SIGTERM", () => server.close(() => process.exit(0)));
