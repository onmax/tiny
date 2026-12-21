// The shared parser's errors in js-yaml 5's words; see core/codes.ts.
import * as shared from "../shared/js-yaml-messages.ts";

export const MESSAGES = `nesting exceeded maxDepth (%s)
comments must be separated from other tokens by white space characters
end of line expected
${shared.NULL_BYTE_TO_YAML_VERSION}

${shared.TAG_ARGS_TO_TAG_PREFIX}

${shared.DIRECTIVES_END_TO_ALIAS_EMPTY}

${shared.MERGE_SIZE_TO_MERGE_KEYS}

${shared.SEQ_INDENT_TO_HEADER_BREAK}

bad indentation of a mapping entry
${shared.QUOTED_END_TO_MISSED_COMMA}


expected ':' after a mapping key

`.split("\n");
