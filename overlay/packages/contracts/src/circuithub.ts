import * as Schema from "effect/Schema";

const Id = Schema.Int.check(Schema.isGreaterThan(0));
const Text = Schema.String.check(Schema.isMaxLength(512));
export const CircuithubWorkspace = Schema.Struct({ slug: Text, name: Text });
export type CircuithubWorkspace = typeof CircuithubWorkspace.Type;
const Quantities = Schema.Array(Id.check(Schema.isLessThanOrEqualTo(100_000))).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(12),
);
const Files = Schema.Array(
  Schema.Struct({
    filename: Text,
    content: Schema.String.check(Schema.isMaxLength(20_000_000)),
  }),
).check(Schema.isMinLength(3), Schema.isMaxLength(100));

export const CircuithubRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["status", "login", "logout", "cancel", "workspaces"]) }),
  Schema.Struct({
    action: Schema.Literal("create"),
    prepareOnly: Schema.optional(Schema.Boolean),
    workspace: Text,
    projectName: Text,
    projectTitle: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
    exportClassification: Text,
    projectId: Schema.NullOr(Id),
    quantities: Quantities,
    files: Files,
  }),
  Schema.Struct({
    action: Schema.Literal("refresh"),
    projectId: Id,
    revisionId: Id,
    quantities: Quantities,
  }),
]);
export type CircuithubRequest = typeof CircuithubRequest.Type;

export const CircuithubAccount = Schema.Struct({
  scope: Schema.optional(Schema.NullOr(Schema.String)),
  connected: Schema.Boolean,
  displayName: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.Number),
  loginPending: Schema.Boolean,
  persistent: Schema.Boolean,
  progress: Schema.NullOr(Schema.String),
});
export type CircuithubAccount = typeof CircuithubAccount.Type;

// Optional metadata keeps older server/desktop responses compatible with newer clients.
const MoneyLine = Schema.Struct({
  type: Schema.String,
  label: Schema.String,
  amount: Schema.String,
});
export const CircuithubPriceBreakdown = Schema.Struct({
  lineItems: Schema.NullOr(Schema.Array(MoneyLine)),
  manufacturingSubtotal: Schema.NullOr(Schema.String),
  discounts: Schema.NullOr(
    Schema.Array(Schema.Struct({ ...MoneyLine.fields, code: Schema.NullOr(Schema.String) })),
  ),
  excludes: Schema.Array(Schema.String),
});
export type CircuithubPriceBreakdown = typeof CircuithubPriceBreakdown.Type;
const PromotionEstimate = Schema.Struct({
  quantity: Id,
  totalPrice: Schema.String,
  unitPrice: Schema.String,
  priorityTotalPrice: Schema.NullOr(Schema.String),
  savings: Schema.NullOr(Schema.String),
});
export const CircuithubQuoteMetadata = Schema.Struct({
  revisionNumber: Schema.optional(Schema.NullOr(Id)),
  createdAt: Schema.optional(Schema.NullOr(Schema.String)),
  expiresAt: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.optional(Schema.NullOr(Schema.String)),
  locked: Schema.optional(Schema.NullOr(Schema.Boolean)),
  superseded: Schema.optional(
    Schema.NullOr(Schema.Struct({ reason: Schema.String, replacedBy: Schema.NullOr(Id) })),
  ),
  promotions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        quantity: Id,
        status: Schema.String,
        summary: Schema.String,
        offerId: Schema.optional(Id),
        designFeedbackId: Schema.optional(Schema.String),
        estimate: Schema.optional(Schema.NullOr(PromotionEstimate)),
      }),
    ),
  ),
  designFeedback: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.optional(Schema.String),
        type: Schema.String,
        summary: Schema.String,
        reasons: Schema.Array(Schema.String),
        docsUrl: Schema.NullOr(Schema.String),
        potential: Schema.NullOr(
          Schema.Struct({
            quantity: Id,
            totalPrice: Schema.String,
            shipDate: Schema.String,
            leadTimeBusinessDays: Schema.Number,
            savings: Schema.NullOr(Schema.String),
          }),
        ),
      }),
    ),
  ),
});
export type CircuithubQuoteMetadata = typeof CircuithubQuoteMetadata.Type;

export const CircuithubQuoteResult = Schema.Struct({
  projectId: Id,
  revisionId: Id,
  camReady: Schema.Boolean,
  importAssumptions: Schema.optional(Schema.Array(Schema.String)),
  quotes: Schema.Array(
    Schema.Struct({
      ...CircuithubQuoteMetadata.fields,
      id: Id,
      quantity: Id,
      currency: Schema.String,
      status: Schema.String,
      orderable: Schema.Boolean,
      offers: Schema.Array(
        Schema.Struct({
          id: Id,
          service: Schema.String,
          checkoutUrl: Schema.NullOr(Schema.String),
          total: Schema.String,
          unitPrice: Schema.NullOr(Schema.String),
          ships: Schema.NullOr(Schema.String),
          fabricationCountry: Schema.optional(Schema.NullOr(Schema.String)),
          assemblyLine: Schema.optional(Schema.NullOr(Schema.String)),
          shipDate: Schema.optional(
            Schema.NullOr(
              Schema.Struct({
                earliest: Schema.NullOr(Schema.String),
                latest: Schema.NullOr(Schema.String),
              }),
            ),
          ),
          breakdown: Schema.optional(CircuithubPriceBreakdown),
        }),
      ),
      blockers: Schema.Array(Schema.String),
      blockerDetails: Schema.optional(
        Schema.Array(Schema.Struct({ code: Schema.String, bomLineIds: Schema.Array(Id) })),
      ),
      manualQuoteReasons: Schema.optional(
        Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
      ),
    }),
  ),
  unresolvedParts: Schema.Array(Schema.String),
  recoveryError: Schema.optional(Schema.NullOr(Schema.String)),
  requestedQuantities: Schema.optional(Schema.Array(Id)),
  pendingQuantities: Schema.optional(Schema.Array(Id)),
});
export type CircuithubQuoteResult = typeof CircuithubQuoteResult.Type;

export const CircuithubResponse = Schema.Struct({
  errorCode: Schema.optional(Schema.Literal("project_name_conflict")),
  workspaces: Schema.optional(Schema.Array(CircuithubWorkspace)),
  ok: Schema.Boolean,
  account: CircuithubAccount,
  quote: Schema.NullOr(CircuithubQuoteResult),
  error: Schema.NullOr(Schema.String),
});
export type CircuithubResponse = typeof CircuithubResponse.Type;

// A pasted callback contains a credential; keep it redacted inside the HTTP API.
export const CircuithubBrowserRequest = Schema.Union([
  CircuithubRequest,
  Schema.Struct({
    action: Schema.Literal("complete_login"),
    callbackUrl: Schema.RedactedFromValue(Schema.String),
  }),
]);
export type CircuithubBrowserRequest = typeof CircuithubBrowserRequest.Type;
export const CircuithubBrowserResponse = Schema.Struct({
  ...CircuithubResponse.fields,
  authorizationUrl: Schema.NullOr(Schema.String),
});
export type CircuithubBrowserResponse = typeof CircuithubBrowserResponse.Type;
