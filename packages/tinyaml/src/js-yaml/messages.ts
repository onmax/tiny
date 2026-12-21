// The shared parser's errors in js-yaml 4's words; see core/codes.ts.
import * as shared from "../shared/js-yaml-messages.ts";

export const MESSAGES = `nesting exceeded maxDepth (%s)


${shared.NULL_BYTE_TO_YAML_VERSION}
unsupported YAML version of the document
${shared.TAG_ARGS_TO_TAG_PREFIX}
unknown document directive "%s"
${shared.DIRECTIVES_END_TO_ALIAS_EMPTY}
unidentified alias "%s"
${shared.MERGE_SIZE_TO_MERGE_KEYS}
incomplete explicit mapping pair; a key node is missed; or followed by a non-tabulated empty line
${shared.SEQ_INDENT_TO_HEADER_BREAK}
missing indentation for block scalar

${shared.QUOTED_END_TO_MISSED_COMMA}

tag suffix cannot contain flow indicator characters
can not read an implicit mapping pair; a colon is missed

non-ASCII line breaks are interpreted as content`.split("\n");
