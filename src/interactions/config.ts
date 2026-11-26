export interface InteractionConfig {
  mongoUri: string;
  mongoDb: string;
}

export function readInteractionConfig(
  environment: NodeJS.ProcessEnv = process.env,
): InteractionConfig {
  const mongoUri = environment.MONGODB_URI?.trim();
  const mongoDb = environment.MONGODB_DB?.trim();
  if (!mongoUri) throw new Error("Falta la variable de entorno MONGODB_URI");
  if (!mongoDb) throw new Error("Falta la variable de entorno MONGODB_DB");
  return { mongoUri, mongoDb };
}
