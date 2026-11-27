import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { ComposerEffortSliderControl } from "./ComposerEffortSliderControl";
import { resetEffortSliderPreferencesForTests } from "./effortSlider.logic";
import type { TraitsSelectionInput } from "./TraitsPicker";

const EFFORT_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "claude-opus",
    name: "Claude Opus",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "effort",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          promptInjectedValues: ["ultrathink"],
          options: [
            { id: "low", label: "Low", description: "Fast replies with light reasoning." },
            {
              id: "medium",
              label: "Medium",
              description: "Balanced thinking depth.",
              isDefault: true,
            },
            { id: "high", label: "High", description: "Thorough multi-step reasoning." },
            { id: "max", label: "Max", description: "Deepest reasoning budget." },
            { id: "ultrathink", label: "Ultrathink" },
          ],
        },
      ],
    }),
  },
  {
    slug: "boolean-thinker",
    name: "Boolean Thinker",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "thinking",
          label: "Thinking",
          type: "boolean",
          currentValue: false,
        },
      ],
    }),
  },
];

function SliderHarness(props: {
  readonly model?: string;
  readonly prompt?: string;
  readonly initialOptions?: ReadonlyArray<ProviderOptionSelection>;
}) {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>(
    props.initialOptions ?? [],
  );
  const [prompt, setPrompt] = useState(props.prompt ?? "");
  const traits: TraitsSelectionInput = {
    provider: ProviderDriverKind.make("claudeAgent"),
    instanceId: ProviderInstanceId.make("claude"),
    models: EFFORT_MODELS,
    model: props.model ?? "claude-opus",
    modelOptions: options,
    promptUltrathink: prompt.toLowerCase().includes("ultrathink") ? "body" : "none",
    onPromptEdit: (edit) => setPrompt(edit),
    onModelOptionsChange: (next) => setOptions(next ?? []),
  };

  return (
    <div>
      <ComposerEffortSliderControl
        traits={traits}
        effortDisplay="label"
        size="sm"
        popupAlign="start"
        hidden={false}
        shortcutLabel="Ctrl+Alt+E"
        ownsEffortShortcut
      />
      <output aria-label="Committed options">{JSON.stringify(options)}</output>
    </div>
  );
}

function createFakeWebGL2Context() {
  return {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    FRAMEBUFFER: 0x8d40,
    TEXTURE_2D: 0x0de1,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    COLOR_BUFFER_BIT: 0x4000,
    TEXTURE0: 0x84c0,
    TRIANGLES: 0x0004,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getUniformLocation: () => ({}),
    deleteProgram: () => {},
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    deleteFramebuffer: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    deleteTexture: () => {},
    clearColor: () => {},
    clear: () => {},
    viewport: () => {},
    useProgram: () => {},
    activeTexture: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    uniform1i: () => {},
    drawArrays: () => {},
    getExtension: () => null,
  } as unknown as WebGL2RenderingContext;
}

function useFreshPreferences(): Disposable {
  resetEffortSliderPreferencesForTests();
  return {
    [Symbol.dispose]: () => resetEffortSliderPreferencesForTests(),
  };
}

it("opens the effort slider popover, updates via tick buttons and keyboard arrows", async () => {
  using _prefs = useFreshPreferences();
  await using screen = await render(<SliderHarness />, { router: false });
  const trigger = screen.getByRole("button", { name: "Thinking: Medium" });
  await userEvent.click(trigger);

  await expect.element(page.getByText("Default")).toBeVisible();
  await expect.element(page.getByText("Balanced thinking depth.")).toBeVisible();

  const slider = page.getByRole("slider", { name: "Thinking" });
  await expect.element(slider).toHaveFocus();
  await expect.element(slider).toHaveValue("1");

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(slider).toHaveValue("2");
  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent('[{"id":"effort","value":"high"}]');

  await userEvent.keyboard("{End}");
  await expect.element(slider).toHaveValue("3");
  await expect.element(page.getByText("Deeper thinking")).toBeVisible();

  await userEvent.keyboard("{Home}");
  await expect.element(slider).toHaveValue("0");
  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent('[{"id":"effort","value":"low"}]');

  await userEvent.click(page.getByRole("button", { name: "High", exact: true }));
  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent('[{"id":"effort","value":"high"}]');
});

it("supports continuous pointer drag with commit on pointerup and rollback on pointercancel", async () => {
  using _prefs = useFreshPreferences();
  await using screen = await render(<SliderHarness />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Thinking: Medium" }));

  const slider = page.getByRole("slider", { name: "Thinking" });
  await expect.element(slider).toBeVisible();
  const sliderEl = slider.element() as HTMLInputElement;
  const railEl = document.querySelector<HTMLElement>(".t3-effort-slider-rail")!;
  const rect = railEl.getBoundingClientRect();

  // Drag toward the far right without releasing: live preview shows Max, committed stays empty.
  await act(() => {
    sliderEl.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        clientX: rect.left + rect.width * 0.5,
      }),
    );
    sliderEl.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        clientX: rect.right - 10,
      }),
    );
  });

  await expect.element(slider).toHaveValue("3");
  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent("[]");

  // Canceling reverts the draft preview back to Medium without committing.
  await act(() => {
    sliderEl.dispatchEvent(
      new PointerEvent("pointercancel", {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
      }),
    );
  });
  await expect.element(slider).toHaveValue("1");
  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent("[]");

  // Drag and release at the far right to commit Max.
  await act(() => {
    sliderEl.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        pointerId: 2,
        isPrimary: true,
        button: 0,
        clientX: rect.left + 20,
      }),
    );
    sliderEl.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        pointerId: 2,
        isPrimary: true,
        clientX: rect.right - 10,
      }),
    );
    sliderEl.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        pointerId: 2,
        isPrimary: true,
        clientX: rect.right - 10,
      }),
    );
  });

  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent('[{"id":"effort","value":"max"}]');
});

it("locks the slider when ultrathink appears in prompt body text", async () => {
  using _prefs = useFreshPreferences();
  await using screen = await render(<SliderHarness prompt="Please ultrathink about this" />, {
    router: false,
  });
  await userEvent.click(screen.getByRole("button", { name: "Thinking: Ultrathink" }));
  await expect.element(page.getByRole("slider", { name: "Thinking" })).toBeDisabled();
  await expect.element(page.getByText('Remove it to change this option.', { exact: false })).toBeVisible();
});

it("renders boolean thinking descriptors as a 2-notch slider", async () => {
  using _prefs = useFreshPreferences();
  await using screen = await render(<SliderHarness model="boolean-thinker" />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Thinking: Off" }));
  const slider = page.getByRole("slider", { name: "Thinking" });
  await expect.element(slider).toHaveValue("0");
  await userEvent.click(page.getByRole("button", { name: "On", exact: true }));
  await expect
    .element(screen.getByRole("status", { name: "Committed options" }))
    .toHaveTextContent('[{"id":"thinking","value":true}]');
});

it("switches palettes and renders mutually exclusive classic vs Ultracode effects", async () => {
  using _prefs = useFreshPreferences();
  using _glSpy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(((type: string) =>
      type === "webgl2" ? createFakeWebGL2Context() : null) as unknown as typeof HTMLCanvasElement.prototype.getContext);

  await using screen = await render(
    <SliderHarness initialOptions={[{ id: "effort", value: "max" }]} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Thinking: Max" }));

  // Classic stardust renders by default at max effort.
  expect(document.querySelector(".t3-effort-slider-sparkles")).not.toBeNull();
  expect(document.querySelector(".t3-effort-slider-ultracode")).toBeNull();

  await userEvent.click(page.getByRole("button", { name: "Slider appearance" }));
  await userEvent.click(page.getByRole("button", { name: "Amethyst" }));
  await expect
    .element(page.getByRole("button", { name: "Amethyst" }))
    .toHaveAttribute("aria-pressed", "true");

  await userEvent.click(page.getByRole("button", { name: "Ultracode" }));
  await vi.waitFor(() => {
    expect(document.querySelector(".t3-effort-slider-ultracode")).not.toBeNull();
    expect(document.querySelector(".t3-effort-slider-sparkles")).toBeNull();
  });

  await userEvent.click(page.getByRole("button", { name: "Stardust" }));
  await vi.waitFor(() => {
    expect(document.querySelector(".t3-effort-slider-sparkles")).not.toBeNull();
    expect(document.querySelector(".t3-effort-slider-ultracode")).toBeNull();
  });
});

it("falls back to classic stardust when WebGL2 initialization fails", async () => {
  using _prefs = useFreshPreferences();
  using _glSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);

  await using screen = await render(
    <SliderHarness initialOptions={[{ id: "effort", value: "max" }]} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Thinking: Max" }));
  await userEvent.click(page.getByRole("button", { name: "Slider appearance" }));
  await userEvent.click(page.getByRole("button", { name: "Ultracode" }));

  await vi.waitFor(() => {
    expect(document.querySelector(".t3-effort-slider-ultracode")).toBeNull();
    expect(document.querySelector(".t3-effort-slider-sparkles")).not.toBeNull();
  });
});
