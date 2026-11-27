import type { Collection, Filter, MongoServerError } from "mongodb";
import type { CleanInteraction } from "../types.js";
import {
  calculateInteractionAnalytics,
  type InteractionAnalytics,
} from "../analytics/calculations.js";

export interface InteractionFilters {
  search?: string;
  idUsuario?: string;
  tipo?: string;
  tema?: string;
  canal?: string;
  sentimiento?: "positivo" | "neutral" | "negativo";
  desde?: Date;
  hasta?: Date;
  limit: number;
  offset: number;
  sort: "timestamp" | "id_interaccion" | "tipo" | "canal" | "sentimiento" | "reacciones_recibidas";
  order: "asc" | "desc";
}

export interface InteractionPage {
  data: CleanInteraction[];
  total: number;
}

export interface InteractionStore {
  ensureIndexes(): Promise<void>;
  list(filters: InteractionFilters): Promise<InteractionPage>;
  findById(id: string): Promise<CleanInteraction | null>;
  create(interaction: CleanInteraction): Promise<boolean>;
  replace(id: string, interaction: CleanInteraction): Promise<CleanInteraction | null>;
  delete(id: string): Promise<boolean>;
  analytics(): Promise<InteractionAnalytics>;
}

function apiInteraction(document: Record<string, unknown>): CleanInteraction {
  const timestamp = document.timestamp;
  const interaction: CleanInteraction = {
    id_interaccion: String(document.id_interaccion),
    id_usuario: String(document.id_usuario),
    timestamp: timestamp instanceof Date ? timestamp.toISOString() : new Date(String(timestamp)).toISOString(),
    canal: String(document.canal),
    tipo: String(document.tipo),
    texto: document.texto === null || document.texto === undefined ? null : String(document.texto),
    tema: String(document.tema),
    sentimiento: Number(document.sentimiento),
    idioma: String(document.idioma),
    dispositivo: String(document.dispositivo),
    longitud_texto: Number(document.longitud_texto),
    reacciones_recibidas: Number(document.reacciones_recibidas),
    etiquetas: Array.isArray(document.etiquetas) ? document.etiquetas.map(String) : [],
  };
  const location = document.ubicacion;
  if (location && typeof location === "object" && !Array.isArray(location)) {
    const value = location as Record<string, unknown>;
    interaction.ubicacion = {
      pais: String(value.pais),
      estado: String(value.estado),
      ciudad: String(value.ciudad),
    };
  }
  return interaction;
}

function mongoDocument(interaction: CleanInteraction): Record<string, unknown> {
  return { ...interaction, timestamp: new Date(interaction.timestamp) };
}

export class MongoInteractionStore implements InteractionStore {
  constructor(private readonly collection: Collection) {}

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.collection.createIndex(
        { id_interaccion: 1 },
        { unique: true, name: "uq_id_interaccion" },
      ),
      this.collection.createIndex({ timestamp: -1 }, { name: "idx_interaccion_timestamp" }),
      this.collection.createIndex(
        { id_usuario: 1, timestamp: -1 },
        { name: "idx_interaccion_usuario_timestamp" },
      ),
    ]);
  }

  async list(filters: InteractionFilters): Promise<InteractionPage> {
    const query: Filter<Record<string, unknown>> = {};
    if (filters.search?.startsWith("I")) query.id_interaccion = filters.search;
    if (filters.search?.startsWith("U")) query.id_usuario = filters.search;
    if (filters.idUsuario) query.id_usuario = filters.idUsuario;
    if (filters.tipo) query.tipo = filters.tipo;
    if (filters.tema) query.tema = filters.tema;
    if (filters.canal) query.canal = filters.canal;
    if (filters.sentimiento === "positivo") query.sentimiento = { $gte: 0.2 };
    if (filters.sentimiento === "neutral") query.sentimiento = { $gt: -0.2, $lt: 0.2 };
    if (filters.sentimiento === "negativo") query.sentimiento = { $lte: -0.2 };
    if (filters.desde || filters.hasta) {
      query.timestamp = {
        ...(filters.desde ? { $gte: filters.desde } : {}),
        ...(filters.hasta ? { $lte: filters.hasta } : {}),
      };
    }
    const [documents, total] = await Promise.all([
      this.collection
        .find(query)
        .sort({ [filters.sort]: filters.order === "asc" ? 1 : -1, id_interaccion: filters.order === "asc" ? 1 : -1 })
        .skip(filters.offset)
        .limit(filters.limit)
        .toArray(),
      this.collection.countDocuments(query),
    ]);
    return { data: documents.map(apiInteraction), total };
  }

  async findById(id: string): Promise<CleanInteraction | null> {
    const document = await this.collection.findOne({ id_interaccion: id });
    return document ? apiInteraction(document) : null;
  }

  async create(interaction: CleanInteraction): Promise<boolean> {
    try {
      await this.collection.insertOne(mongoDocument(interaction));
      return true;
    } catch (error) {
      if ((error as MongoServerError).code === 11000) return false;
      throw error;
    }
  }

  async replace(id: string, interaction: CleanInteraction): Promise<CleanInteraction | null> {
    const document = await this.collection.findOneAndReplace(
      { id_interaccion: id },
      mongoDocument(interaction),
      { returnDocument: "after" },
    );
    return document ? apiInteraction(document) : null;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.collection.deleteOne({ id_interaccion: id });
    return result.deletedCount === 1;
  }

  async analytics(): Promise<InteractionAnalytics> {
    const documents = await this.collection.find({}).toArray();
    return calculateInteractionAnalytics(documents.map(apiInteraction));
  }
}
