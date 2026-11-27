import type { CleanInteraction } from "../types.js";

export type InteractionEventType =
  | "interaccion.creada"
  | "interaccion.actualizada"
  | "interaccion.eliminada"
  | "miembro.creado"
  | "miembro.actualizado"
  | "miembro.desactivado"
  | "metricas.actualizadas"
  | "dashboard.actualizado";

export interface InteractionEvent {
  type: InteractionEventType;
  occurredAt: string;
  data: CleanInteraction | Record<string, unknown>;
}

export interface InteractionEventPublisher {
  publish(event: InteractionEvent): void;
}

type InteractionEventListener = (event: InteractionEvent) => void;

export class InteractionEventBroker implements InteractionEventPublisher {
  private readonly listeners = new Set<InteractionEventListener>();

  constructor(private readonly onListenerError: (error: unknown) => void = () => undefined) {}

  publish(event: InteractionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }

  subscribe(listener: InteractionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export function interactionEvent(
  type: InteractionEventType,
  data: CleanInteraction,
): InteractionEvent {
  return { type, occurredAt: new Date().toISOString(), data };
}

export function adminEvent(
  type: Exclude<InteractionEventType, "interaccion.creada" | "interaccion.actualizada" | "interaccion.eliminada">,
  data: Record<string, unknown>,
): InteractionEvent {
  return { type, occurredAt: new Date().toISOString(), data };
}
