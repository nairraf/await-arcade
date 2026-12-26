import { apiId } from "./profile.js"

/**
 * The OpenCode RPC contract. It is plain JavaScript so the server entry can
 * import it at runtime without pulling in `@opencode/plugin`.
 */
const define = (definition) => definition

export const Api = define({
  id: apiId,
  methods: {
    start: {
      input: {
        type: "object",
        properties: {
          gameId: { type: "string" },
          modeId: { type: "string" },
          seed: { type: "number" },
          ghostId: { type: "string" },
          anchored: { type: "boolean" },
        },
        required: ["gameId", "modeId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    submit: {
      input: {
        type: "object",
        properties: {
          runId: { type: "string" },
          replay: { type: "object" },
        },
        required: ["runId", "replay"],
        additionalProperties: true,
      },
      output: { type: "object", additionalProperties: true },
    },
    best: {
      input: {
        type: "object",
        properties: {
          gameId: { type: "string" },
          modeId: { type: "string" },
        },
        required: ["gameId", "modeId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    board: {
      input: {
        type: "object",
        properties: {
          gameId: { type: "string" },
          modeId: { type: "string" },
        },
        required: ["gameId", "modeId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    playerBest: {
      input: {
        type: "object",
        properties: {
          gameId: { type: "string" },
          modeId: { type: "string" },
        },
        required: ["gameId", "modeId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    daily: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    dailyStart: {
      input: {
        type: "object",
        properties: {
          challengeId: { type: "string" },
        },
        required: ["challengeId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    dailyBoard: {
      input: {
        type: "object",
        properties: {
          challengeId: { type: "string" },
        },
        required: ["challengeId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    ghost: {
      input: {
        type: "object",
        properties: {
          ghostId: { type: "string" },
        },
        required: ["ghostId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    seedBoard: {
      input: {
        type: "object",
        properties: {
          gameId: { type: "string" },
          modeId: { type: "string" },
          seed: { type: "number" },
          version: { type: "string" },
          anchored: { type: "boolean" },
        },
        required: ["gameId", "modeId", "seed"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    seedStatus: {
      input: {
        type: "object",
        properties: {
          gameId: { type: "string" },
          modeId: { type: "string" },
          seed: { type: "number" },
          version: { type: "string" },
          anchored: { type: "boolean" },
        },
        required: ["gameId", "modeId", "seed"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    profile: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    status: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    authStatus: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    authStart: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    authPoll: {
      input: {
        type: "object",
        properties: {
          flowId: { type: "string" },
        },
        required: ["flowId"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    authSignOut: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    deleteAccount: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object", additionalProperties: true },
    },
    updateName: {
      input: {
        type: "object",
        properties: {
          displayName: { type: "string" },
        },
        required: ["displayName"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
    nameAvailable: {
      input: {
        type: "object",
        properties: {
          displayName: { type: "string" },
        },
        required: ["displayName"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
  },
  // Core reads `definition.events` unconditionally.
  events: {},
})
