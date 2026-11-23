#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import "dotenv/config";
import { runEtl, rewriteSummary } from "./etl.js";
import { LoadError, loadCleanData } from "./load.js";

interface CliOptions {
  usersCsv: string;
  interactionsCsv: string;
  outputDir: string;
  load: boolean;
}

const HELP = `COMMUNITY 360 ETL

Uso:
  npm run etl -- [opciones]

Opciones:
  --usuarios <ruta>       CSV del padron
  --interacciones <ruta>  CSV de interacciones
  --salida <ruta>         Carpeta de exportacion (predeterminado: output)
  --cargar                Activa explicitamente la carga PostgreSQL -> MongoDB
  --help                   Muestra esta ayuda
`;

function takeValue(args: string[], index: number, name: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Falta el valor de ${name}`);
  return value;
}

export function parseArguments(args: string[]): CliOptions {
  const result: CliOptions = {
    usersCsv: path.resolve("Docs", "comunidad_virtual_usuarios.csv"),
    interactionsCsv: path.resolve("Docs", "comunidad_virtual_1000_interacciones.csv"),
    outputDir: path.resolve("output"),
    load: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--help") {
      console.log(HELP);
      process.exit(0);
    }
    if (argument === "--cargar") {
      result.load = true;
      continue;
    }
    if (argument === "--usuarios") {
      result.usersCsv = path.resolve(takeValue(args, index, argument));
      index += 1;
      continue;
    }
    if (argument === "--interacciones") {
      result.interactionsCsv = path.resolve(takeValue(args, index, argument));
      index += 1;
      continue;
    }
    if (argument === "--salida") {
      result.outputDir = path.resolve(takeValue(args, index, argument));
      index += 1;
      continue;
    }
    throw new Error(`Argumento desconocido: ${argument}`);
  }
  return result;
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const result = await runEtl({
    usersCsv: options.usersCsv,
    interactionsCsv: options.interactionsCsv,
    outputDir: options.outputDir,
    mode: options.load ? "carga" : "local",
  });
  console.log(
    `ETL local completado: ${result.members.length} miembros, ${result.interactions.length} interacciones y ${result.quarantine.length} filas en cuarentena.`,
  );
  console.log(`Resumen: ${result.outputPaths.summary}`);
  if (!options.load) return;

  try {
    result.summary.carga = await loadCleanData(result.members, result.interactions);
    await rewriteSummary(result);
    console.log(`Carga terminada con estado: ${result.summary.carga.estado}.`);
  } catch (error) {
    if (error instanceof LoadError) {
      result.summary.carga = error.loadSummary;
      await rewriteSummary(result);
    }
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(`Error ETL: ${error instanceof Error ? error.message : "error desconocido"}`);
  process.exitCode = 1;
});
