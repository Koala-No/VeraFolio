"""Interpret a small integer-only language from the desktop trace command."""

import ast
import json
import operator
import sys


ARITHMETIC = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
}
COMPARE = {
    ast.Lt: operator.lt, ast.LtE: operator.le, ast.Eq: operator.eq,
    ast.NotEq: operator.ne, ast.Gt: operator.gt, ast.GtE: operator.ge,
}


class Problem(Exception):
    pass


def integer(value):
    if type(value) is not int:
        raise Problem("unsupported")
    if abs(value) >= 2**53:
        raise Problem("arithmetic")
    return value


def calculate(op, left, right):
    if type(op) not in ARITHMETIC:
        raise Problem("unsupported")
    if isinstance(op, (ast.FloorDiv, ast.Mod)) and right == 0:
        raise Problem("arithmetic")
    return integer(ARITHMETIC[type(op)](integer(left), integer(right)))


class Trace:
    def __init__(self, inputs):
        self.vars = {"input": inputs.copy()}
        self.inputs = iter(inputs)
        self.line = 1
        self.frames = []
        self.remaining = 2 * 1024 * 1024 - len('{"frames":[]}')
        self.stdout = ""

    def record(self, event):
        if len(self.frames) == 128:
            raise Problem("limit")
        scalars = {}
        arrays = {}
        for name, value in self.vars.items():
            if isinstance(value, list):
                arrays[name] = list(map(str, value))
            else:
                scalars[name] = str(value)
        if len(scalars) > 64 or len(arrays) > 32:
            raise Problem("limit")
        frame = dict(step=len(self.frames) + 1, line=self.line, event=event,
                     stack_vars=scalars, array_slots=arrays, heap_nodes={}, pointer_edges={})
        if self.stdout:
            frame["stdout"] = self.stdout
        encoded = json.dumps(frame, separators=(",", ":"))
        self.remaining -= len(encoded) + bool(self.frames)
        if self.remaining < 0:
            raise Problem("limit")
        self.frames.append(encoded)

    def location(self, node):
        match node:
            case ast.Name(id=name):
                if name in ("input", "int", "range", "len", "print"):
                    raise Problem("unsupported")
                if len(name) > 32:
                    raise Problem("limit")
                return self.vars, name
            case ast.Subscript(value=array, slice=index):
                values = self.value(array)
                if not isinstance(values, list):
                    raise Problem("unsupported")
                offset = integer(self.value(index))
                if not -len(values) <= offset < len(values):
                    raise Problem("index")
                return values, offset
        raise Problem("unsupported")

    def value(self, node):
        match node:
            case ast.Constant(value=n):
                return integer(n)
            case ast.Name(id=name):
                if name not in self.vars:
                    raise Problem("name")
                return self.vars[name]
            case ast.List(elts=items):
                if len(items) > 64:
                    raise Problem("limit")
                return [integer(self.value(item)) for item in items]
            case ast.Subscript():
                values, offset = self.location(node)
                return values[offset]
            case ast.UnaryOp(op=ast.USub(), operand=x):
                return -integer(self.value(x))
            case ast.UnaryOp(op=ast.UAdd(), operand=x):
                return integer(self.value(x))
            case ast.BinOp(left=x, op=op, right=y):
                return calculate(op, self.value(x), self.value(y))
            case ast.Call(func=ast.Name(id="len"), args=[arg], keywords=[]):
                values = self.value(arg)
                if isinstance(values, list):
                    return len(values)
            case ast.Call(func=ast.Name(id="int"), args=[
                ast.Call(func=ast.Name(id="input"), args=[], keywords=[])
            ], keywords=[]):
                try:
                    return next(self.inputs)
                except StopIteration:
                    raise Problem("input") from None
        raise Problem("unsupported")

    def condition(self, node):
        match node:
            case ast.BoolOp(op=ast.And(), values=items):
                return all(self.condition(x) for x in items)
            case ast.BoolOp(op=ast.Or(), values=items):
                return any(self.condition(x) for x in items)
            case ast.UnaryOp(op=ast.Not(), operand=x):
                return not self.condition(x)
            case ast.Compare(left=x, ops=ops, comparators=ys):
                left = integer(self.value(x))
                for op, y in zip(ops, ys):
                    if type(op) not in COMPARE:
                        raise Problem("unsupported")
                    right = integer(self.value(y))
                    if not COMPARE[type(op)](left, right):
                        return False
                    left = right
                return True
        return bool(integer(self.value(node)))

    def assign(self, target, value):
        store, key = self.location(target)
        store[key] = integer(value) if isinstance(store, list) else value

    def run(self, body):
        for stmt in body:
            self.line = stmt.lineno
            match stmt:
                case ast.Assign(targets=[ast.Tuple(elts=targets)], value=ast.Tuple(elts=items)):
                    if len(items) != len(targets) or len(items) != 2:
                        raise Problem("unsupported")
                    values = [self.value(x) for x in items]
                    for target, value in zip(targets, values):
                        self.assign(target, value)
                case ast.Assign(targets=[target], value=x):
                    self.assign(target, self.value(x))
                case ast.AugAssign(target=target, op=op, value=x):
                    store, key = self.location(target)
                    if isinstance(store, dict) and key not in store:
                        raise Problem("name")
                    store[key] = calculate(op, store[key], self.value(x))
                case ast.Expr(value=ast.Call(func=ast.Name(id="print"), args=args, keywords=[])):
                    self.stdout += " ".join(str(self.value(arg)) for arg in args) + "\n"
                    if len(self.stdout) > 4096:
                        raise Problem("limit")
                    self.record("io")
                    continue
                case ast.If(test=test):
                    taken = self.condition(test)
                    self.record("branch")
                    self.run(stmt.body if taken else stmt.orelse)
                    continue
                case ast.While(test=test, orelse=[]):
                    while True:
                        self.line = stmt.lineno
                        taken = self.condition(test)
                        self.record("branch")
                        if not taken:
                            break
                        self.run(stmt.body)
                    continue
                case ast.For(target=ast.Name() as target, orelse=[], iter=ast.Call(
                    func=ast.Name(id="range"), args=args, keywords=[]
                )) if 1 <= len(args) <= 3:
                    bounds = [integer(self.value(x)) for x in args]
                    if len(bounds) == 3 and not bounds[2]:
                        raise Problem("arithmetic")
                    indices = range(*bounds)
                    if not indices:
                        self.record("branch")
                    for i in indices:
                        self.line = stmt.lineno
                        self.assign(target, i)
                        self.record("branch")
                        self.run(stmt.body)
                    continue
                case _:
                    raise Problem("unsupported")
            self.record("assign")


request = json.load(sys.stdin)
trace = Trace(request["inputs"])
try:
    tree = ast.parse(request["source"])
    if not tree.body:
        raise Problem("syntax")
    trace.run(tree.body)
except SyntaxError as error:
    result = json.dumps({"error": "syntax", "line": error.lineno or 1})
except Problem as error:
    result = json.dumps({"error": error.args[0], "line": trace.line})
except RecursionError:
    result = json.dumps({"error": "limit", "line": trace.line})
else:
    result = '{"frames":[' + ",".join(trace.frames) + ']}'
sys.stdout.write(result)
