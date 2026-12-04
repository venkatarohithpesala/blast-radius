// @ts-check
/**
 * Every kind of breaking change Blast Radius can report.
 *
 * The string values are a stable public format: they are sent to the Jira
 * app and shown by Rovo / MCP tools, so never rename an existing value.
 * Add new kinds instead.
 *
 * "Request" data is sent BY the client; "response" data is read BY the client.
 */
export const BreakingChangeKind = Object.freeze({
  // --- Operations ---------------------------------------------------------
  /** An operation (method + path) is gone. */
  OPERATION_REMOVED: 'operation_removed',
  /** An operation that needed no authentication now needs it. */
  SECURITY_ADDED: 'security_added',

  // --- Request: things the client must now send or must stop sending ------
  /** A new parameter that clients must send. */
  REQUIRED_PARAMETER_ADDED: 'required_parameter_added',
  /** An optional parameter is now required. */
  PARAMETER_BECAME_REQUIRED: 'parameter_became_required',
  /** A request body is now required. */
  REQUEST_BODY_BECAME_REQUIRED: 'request_body_became_required',
  /** A request format (e.g. application/json) is no longer accepted. */
  REQUEST_MEDIA_TYPE_REMOVED: 'request_media_type_removed',
  /** A new request field that clients must send. */
  REQUIRED_PROPERTY_ADDED: 'required_property_added',
  /** An optional request field is now required. */
  PROPERTY_BECAME_REQUIRED: 'property_became_required',
  /** A request field was removed and unknown fields are now rejected. */
  REQUEST_PROPERTY_REMOVED: 'request_property_removed',
  /** A value clients may send is no longer allowed. */
  ENUM_VALUE_REMOVED: 'enum_value_removed',
  /** A request limit got stricter (max length, minimum, pattern...). */
  CONSTRAINT_TIGHTENED: 'constraint_tightened',

  // --- Response: things the client reads that changed under it -------------
  /** A success response code (e.g. 200) is gone. */
  RESPONSE_REMOVED: 'response_removed',
  /** A success response format is gone. */
  RESPONSE_MEDIA_TYPE_REMOVED: 'response_media_type_removed',
  /** A response field clients may read is gone. */
  RESPONSE_PROPERTY_REMOVED: 'response_property_removed',
  /** A response field that was always present may now be missing. */
  RESPONSE_PROPERTY_BECAME_OPTIONAL: 'response_property_became_optional',
  /** A response can contain a value clients don't know. */
  ENUM_VALUE_ADDED: 'enum_value_added',

  // --- Both directions ----------------------------------------------------
  /** A field's type changed in a way that breaks clients. */
  TYPE_CHANGED: 'type_changed',
});

/**
 * @typedef {typeof BreakingChangeKind[keyof typeof BreakingChangeKind]} BreakingChangeKindValue
 */
