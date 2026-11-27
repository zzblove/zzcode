import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  DesktopPetBalancePushInputSchema,
  DesktopPetStateSchema,
  DesktopPetWorkStatusInputSchema,
} from "@t3tools/contracts";

import * as DesktopPetManager from "../../pet/DesktopPetManager.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getPetState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_GET_STATE_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopPetStateSchema,
  handler: Effect.fn("desktop.ipc.pet.getState")(function* () {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    return yield* manager.getState;
  }),
});

export const setPetEnabled = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_SET_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopPetStateSchema,
  handler: Effect.fn("desktop.ipc.pet.setEnabled")(function* (enabled) {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    return yield* manager.setEnabled(enabled);
  }),
});

export const setPetDirectory = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_SET_DIRECTORY_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: DesktopPetStateSchema,
  handler: Effect.fn("desktop.ipc.pet.setDirectory")(function* (directory) {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    return yield* manager.setDirectory(directory);
  }),
});

export const restartPet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_RESTART_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopPetStateSchema,
  handler: Effect.fn("desktop.ipc.pet.restart")(function* () {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    return yield* manager.restart;
  }),
});

export const openPetSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_OPEN_SETTINGS_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.pet.openSettings")(function* () {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    return yield* manager.openSettings;
  }),
});

export const updatePetWorkStatus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_UPDATE_WORK_STATUS_CHANNEL,
  payload: DesktopPetWorkStatusInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pet.updateWorkStatus")(function* (input) {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    yield* manager.updateWorkStatus(input);
  }),
});

export const clearPetWorkStatus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_CLEAR_WORK_STATUS_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pet.clearWorkStatus")(function* () {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    yield* manager.clearWorkStatus;
  }),
});

export const syncPetBalance = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_SYNC_BALANCE_CHANNEL,
  payload: DesktopPetBalancePushInputSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.pet.syncBalance")(function* (input) {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    return yield* manager.syncBalance(input);
  }),
});

export const setPetFocusReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PET_SET_FOCUS_READY_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pet.setFocusReady")(function* (ready) {
    const manager = yield* DesktopPetManager.DesktopPetManager;
    yield* manager.setFocusReady(ready);
  }),
});
