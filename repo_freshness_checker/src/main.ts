import { CliError, runCli } from "./cli.ts";
import { parseWebOptions, startWebApp } from "./web-server.ts";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === "--web") {
    let options: ReturnType<typeof parseWebOptions>;
    try {
      options = parseWebOptions(argv[0] === "--web" ? argv.slice(1) : []);
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
      return;
    }
    try {
      const app = await startWebApp(options);
      console.log(`Repository Freshness is ready at ${app.url}`);
      const shutdown = (): void => {
        void app.close().catch((error: unknown) => {
          console.error(
            `Error shutting down web app: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = error instanceof CliError ? 2 : 1;
    }
    return;
  }
  try {
    process.exitCode = await runCli(argv);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof CliError ? 2 : 1;
  }
}

if (import.meta.main) await main();
