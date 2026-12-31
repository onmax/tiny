// jju 1.4.0's lib/document.js (MIT, Copyright (c) 2013 Alex Kocharin), unchanged
// but for imports in place of require(), exports in place of module.exports,
// branches that never run left out, and changes marked "tinyjson5": an index
// that update finds tokens with, and assignments and deletes that fail
// silently, as in sloppy mode.
import { analyze } from './analyze.js'
import { assert } from './assert.js'
import { tokenize } from './parse.js'
import { stringify } from './stringify.js'
import { sloppyDelete, sloppySet } from './sloppy.js'







function isObject(x) {
  return typeof(x) === 'object' && x !== null
}

function value_to_tokenlist(value, stack, options, is_key, indent) {
  options = Object.create(options)
  sloppySet(options, '_stringify_key', !!is_key)

  if (indent) {
    sloppySet(options, '_prefix', indent.prefix.map(function(x) {
      return x.raw
    }).join(''))
  }

  if (options._splitMin == null) sloppySet(options, '_splitMin', 0)
  if (options._splitMax == null) sloppySet(options, '_splitMax', 0)

  var stringified = stringify(value, options)

  if (is_key) {
    return [ { raw: stringified, type: 'key', stack: stack, value: value } ]
  }

  sloppySet(options, '_addstack', stack)
  var result = tokenize(stringified, {
    _addstack: stack,
  })
  result.data = null
  return result
}

// '1.2.3' -> ['1','2','3']
function arg_to_path(path) {
  // array indexes
  if (typeof(path) === 'number') path = String(path)

  if (path === '') path = []
  if (typeof(path) === 'string') path = path.split('.')

  if (!Array.isArray(path)) throw Error('Invalid path type, string or array expected')
  return path
}

// tinyjson5: splice by stable token references so edits never shift siblings.
// Copy tokens because indentation may reuse the same whitespace several times.
function insert(before, after, tokens) {
  for (var token of tokens) {
    before.next = { ...token, prev: before }
    before = before.next
  }
  before.next = after
  after.prev = before
}

// Each path changes once during update. Index a container on first use.
// Repeated keys can span multiple values, so fall back to jju's scan.
function find_element_in_tokenlist(element, lvl, doc, position) {
  var begin = position[0], end = position[1], child
  if (doc._index && !doc._scan) {
    var ids = doc._index.get(begin)
    if (ids === false) {
      doc._scan = true
    } else if (!ids) {
      doc._index.set(begin, ids = new Map())
      for (var t=begin; t!==end.next; t=t.next) {
        var key = index_key(t.stack[lvl])
        if (key === undefined) continue
        if (child && child[1] === t.prev) {
          child[1] = t
        } else if (ids.has(key)) {
          doc._index.set(begin, false)
          doc._scan = true
          break
        } else {
          ids.set(key, child = [t, t])
        }
      }
    }
    if (!doc._scan) {
      child = ids.get(index_key(element))
      return child && child[0].stack[lvl] == element ? child.slice() : false
    }
  }
  while(begin.stack[lvl] != element) {
    if (begin === end) return false
    begin = begin.next
  }
  while(end.stack[lvl] != element) end = end.prev
  return [begin, end]
}

// tinyjson5: a number for keys that may be == to a number in a token's stack
function index_key(key) {
  return isNaN(key) ? key : +key
}

function is_whitespace(token_type) {
  return token_type === 'whitespace'
      || token_type === 'newline'
      || token_type === 'comment'
}

function find_first_non_ws_token(begin, end) {
  while(is_whitespace(begin.type)) {
    if (begin === end) return false
    begin = begin.next
  }
  return begin
}

function find_last_non_ws_token(begin, end) {
  while(is_whitespace(end.type)) {
    if (end === begin.prev) return false
    end = end.prev
  }
  return end
}

/*
 * when appending a new element of an object/array, we are trying to
 * figure out the style used on the previous element
 *
 * return {prefix, sep1, sep2, newline}
 *
 *      '    "key" :  "element"    \r\n'
 * prefix^^^^ sep1^ ^^sep2
 *
 * begin - the beginning of the object/array
 * end - last token of the last element (value or comma usually)
 */
function detect_indent_style(is_array, begin, end, level) {
  var result = {
    sep1: [],
    sep2: [],
    prefix: [],
    newline: [],
  }

  if (end.type === 'separator' && end.stack.length !== level+1 && end.raw !== ',') {
    // either a beginning of the array (no last element) or other weird situation
    //
    // just return defaults
    return result
  }

  //                              ' "key"  : "value"  ,'
  // skipping last separator, we're now here        ^^
  if (end.type === 'separator')
    end = find_last_non_ws_token(begin, end.prev)
  if (end === false) return result

  //                              ' "key"  : "value"  ,'
  // skipping value                          ^^^^^^^
  while(end.stack.length > level) end = end.prev

  if (!is_array) {
    while(is_whitespace(end.type)) {
      if (end === begin.prev) return result
      if (end.type === 'whitespace') {
        result.sep2.unshift(end)
      } else {
        // newline, comment or other unrecognized codestyle
        return result
      }
      end = end.prev
    }

    //                              ' "key"  : "value"  ,'
    // skipping separator                    ^
    assert.equal(end.type, 'separator')
    assert.equal(end.raw, ':')
    while(is_whitespace((end = end.prev).type)) {
      if (end === begin.prev) return result
      if (end.type === 'whitespace') {
        result.sep1.unshift(end)
      } else {
        // newline, comment or other unrecognized codestyle
        return result
      }
    }

    assert.equal(end.type, 'key')
    end = end.prev
  }

  //                              ' "key"  : "value"  ,'
  // skipping key                   ^^^^^
  while(is_whitespace(end.type)) {
    if (end === begin.prev) return result
    if (end.type === 'whitespace') {
      result.prefix.unshift(end)
    } else if (end.type === 'newline') {
      result.newline.unshift(end)
      return result
    } else {
      // comment or other unrecognized codestyle
      return result
    }
    end = end.prev
  }

  return result
}

function Document(text, options) {
  var self = Object.create(Document.prototype)

  if (options == null) options = {}
  //options._structure = true
  var tokens = tokenize(text, options)
  var root = self._root = {}
  insert(root, root, tokens)
  self._data = tokens.data
  tokens.data = null
  self._options = options

  var stats = analyze(text, options)
  if (options.indent == null) {
    sloppySet(options, 'indent', stats.indent)
  }
  if (options.quote == null) {
    sloppySet(options, 'quote', stats.quote)
  }
  if (options.quote_keys == null) {
    sloppySet(options, 'quote_keys', stats.quote_keys)
  }
  if (options.no_trailing_comma == null) {
    sloppySet(options, 'no_trailing_comma', !stats.has_trailing_comma)
  }
  return self
}

// return true if it's a proper object
//        throw otherwise
function check_if_can_be_placed(key, object, is_unset) {
  //if (object == null) return false
  function error(add) {
    return Error("You can't " + (is_unset ? 'unset' : 'set') + " key '" + key + "'" + add)
  }

  if (!isObject(object)) {
    throw error(' of an non-object')
  }
  if (Array.isArray(object)) {
    // array, check boundary
    if (String(key).match(/^\d+$/)) {
      key = Number(String(key))
      if (object.length < key || (is_unset && object.length === key)) {
        throw error(', out of bounds')
      } else if (is_unset && object.length !== key+1) {
        throw error(' in the middle of an array')
      } else {
        return true
      }
    } else {
      throw error(' of an array')
    }
  } else {
    // object
    return true
  }
}

// usage: document.set('path.to.something', 'value')
//    or: document.set(['path','to','something'], 'value')
Document.prototype.set = function(path, value) {
  path = arg_to_path(path)

  // updating this._data and check for errors
  if (path.length === 0) {
    if (value === undefined) throw Error("can't remove root document")
    this._data = value
    var new_key = false

  } else {
    var data = this._data

    for (var i=0; i<path.length-1; i++) {
      check_if_can_be_placed(path[i], data, false)
      data = data[path[i]]
    }
    if (i === path.length-1) {
      check_if_can_be_placed(path[i], data, value === undefined)
    }

    var new_key = !(path[i] in data)

    if (value === undefined) {
      if (Array.isArray(data)) {
        data.pop()
      } else {
        sloppyDelete(data, path[i])
      }
    } else {
      sloppySet(data, path[i], value)
    }
  }

  // A repeated key only makes the rest of this path ambiguous.
  this._scan = false
  var root = this._root
  if (root.next === root)
    insert(root, root, [ { raw: '', type: 'literal', stack: [], value: undefined } ])

  var position = [
    find_first_non_ws_token(root.next, root.prev),
    find_last_non_ws_token(root.next, root.prev),
  ]
  for (var i=0; i<path.length-1; i++) {
    position = find_element_in_tokenlist(path[i], i, this, position)
    if (position == false) throw Error('internal error, please report this')
  }
  // assume that i == path.length-1 here

  if (path.length === 0) {
    var newtokens = value_to_tokenlist(value, path, this._options)
    // all good

  } else if (!new_key) {
    // replace old value with a new one (or deleting something)
    var pos_old = position
    position = find_element_in_tokenlist(path[i], i, this, position)

    if (value === undefined && position !== false) {
      // deleting element (position !== false ensures there's something)
      var newtokens = []

      if (!Array.isArray(data)) {
        // removing element from an object, `{x:1, key:CURRENT} -> {x:1}`
        // removing sep, literal and optional sep
        // ':'
        var pos2 = find_last_non_ws_token(pos_old[0], position[0].prev)
        assert.equal(pos2.type, 'separator')
        assert.equal(pos2.raw, ':')
        sloppySet(position, 0, pos2)

        // key
        var pos2 = find_last_non_ws_token(pos_old[0], position[0].prev)
        assert.equal(pos2.type, 'key')
        assert.equal(pos2.value, path[path.length-1])
        sloppySet(position, 0, pos2)
      }

      // removing comma in arrays and objects
      // tinyjson5: deleting the first key leaves its whitespace and comments, so
      // keep where they end instead of walking them again for the next key
      var last = position[0].prev, gap = this._gap
      var pos2 = last
      while (is_whitespace(pos2.type)) pos2 = pos2 === gap?.last ? gap.open : pos2.prev
      assert.equal(pos2.type, 'separator')
      if (pos2.raw === ',') {
        sloppySet(position, 0, pos2)
      } else {
        // only update deletes a container's keys in a row, after adding any
        if (this._index) this._gap = { last: last, open: pos2 }
        // beginning of the array/object, so we should remove trailing comma instead
        pos2 = find_first_non_ws_token(position[1].next, pos_old[1])
        assert.equal(pos2.type, 'separator')
        if (pos2.raw === ',') {
          sloppySet(position, 1, pos2)
        }
      }

    } else {
      var indent = detect_indent_style(Array.isArray(data), pos_old[0], position[1]?.prev, i)
      var newtokens = value_to_tokenlist(value, path, this._options, false, indent)
    }

  } else {
    // insert new key, that's tricky
    var path_1 = path.slice(0, i)

    //  find a last separator after which we're inserting it
    var pos2 = find_last_non_ws_token(position[0].next, position[1].prev)
    assert(pos2 !== false)

    var indent = detect_indent_style(Array.isArray(data), position[0].next, pos2, i)

    var newtokens = value_to_tokenlist(value, path, this._options, false, indent)

    // adding leading whitespaces according to detected codestyle
    var prefix = indent.newline.concat(indent.prefix)

    // adding '"key":' (as in "key":"value") to object values
    if (!Array.isArray(data)) {
      prefix = prefix.concat(
        value_to_tokenlist(path[path.length-1], path_1, this._options, true),
        indent.sep1,
        {raw: ':', type: 'separator', stack: path_1},
        indent.sep2
      )
    }

    newtokens.unshift.apply(newtokens, prefix)

    // check if prev token is a separator AND they're at the same level
    if (pos2.type === 'separator' && pos2.stack.length === path.length-1) {
      // previous token is either , or [ or {
      if (pos2.raw === ',') {
        // restore ending comma
        newtokens.push({raw: ',', type: 'separator', stack: path_1})
      }
    } else {
      // previous token isn't a separator, so need to insert one
      newtokens.unshift({raw: ',', type: 'separator', stack: path_1})
    }

    assert.equal(position[1].type, 'separator')
    sloppySet(position, 0, pos2.next)
    sloppySet(position, 1, pos2)
  }

  insert(position[0].prev, position[1].next, newtokens)
  return this
}

// convenience method
Document.prototype.unset = function(path) {
  return this.set(path, undefined)
}

Document.prototype.get = function(path) {
  path = arg_to_path(path)

  var data = this._data
  for (var i=0; i<path.length; i++) {
    if (!isObject(data)) return undefined
    data = data[path[i]]
  }
  return data
}

Document.prototype.has = function(path) {
  path = arg_to_path(path)

  var data = this._data
  for (var i=0; i<path.length; i++) {
    if (!isObject(data)) return false
    data = data[path[i]]
  }
  return data !== undefined
}

// compare old object and new one, and change differences only
Document.prototype.update = function(value) {
  var self = this
  // tinyjson5: this sets each path once, so new keys can stay out of the index
  self._index = new Map()
  try {
    change([], self._data, value)
  } finally {
    self._index = self._gap = null
  }
  return self

  function change(path, old_data, new_data) {
    if (!isObject(new_data) || !isObject(old_data)) {
      // if source or dest is primitive, just replace
      if (new_data !== old_data)
        self.set(path, new_data)

    } else if (Array.isArray(new_data) != Array.isArray(old_data)) {
      // old data is an array XOR new data is an array, replace as well
      self.set(path, new_data)

    } else if (Array.isArray(new_data)) {
      // both values are arrays here

      if (new_data.length > old_data.length) {
        // adding new elements, so going forward
        for (var i=0; i<new_data.length; i++) {
          path.push(String(i))
          change(path, old_data[i], new_data[i])
          path.pop()
        }

      } else {
        // removing something, so going backward
        for (var i=old_data.length-1; i>=0; i--) {
          path.push(String(i))
          change(path, old_data[i], new_data[i])
          path.pop()
        }
      }

    } else {
      // both values are objects here
      for (var i in new_data) {
        path.push(String(i))
        change(path, old_data[i], new_data[i])
        path.pop()
      }

      for (var i in old_data) {
        if (i in new_data) continue
        path.push(String(i))
        change(path, old_data[i], new_data[i])
        path.pop()
      }
    }
  }
}

Document.prototype.toString = function() {
  var text = ''
  for (var t=this._root.next; t!==this._root; t=t.next) text += t.raw
  return text
}

function updateJSON(source, new_value, options) {
  return Document(source, options).update(new_value).toString()
}

export { Document, updateJSON as update }
