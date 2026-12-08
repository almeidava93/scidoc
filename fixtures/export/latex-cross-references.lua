local reference_names = {
  sec = "Section",
  eq = "Equation",
  fig = "Figure",
  tbl = "Table",
}

function Div(block)
  local child = block.content[1]
  if #block.content ~= 1 or not child then
    return
  end

  local identifier = block.identifier
  if identifier:match("^tbl%-[%w%-]+$") and child.t == "Table" then
    child.identifier = identifier
    return child
  end

  if identifier:match("^eq%-[%w%-]+$") and child.t == "Para" then
    local math = child.content[1]
    if #child.content == 1 and math.t == "Math" and math.mathtype == "DisplayMath" then
      return pandoc.RawBlock("latex", table.concat({
        "\\begin{equation}",
        "\\label{" .. identifier .. "}",
        math.text:match("^%s*(.-)%s*$"),
        "\\end{equation}",
      }, "\n"))
    end
  end
end

function Link(link)
  if not link.classes:includes("cross-reference") then
    return
  end

  local identifier = link.target:match("^#([%w%-]+)$")
  local prefix = identifier and identifier:match("^(%a+)%-")
  local name = reference_names[prefix]
  if not name then
    error("Unsupported scientific cross-reference: " .. link.target)
  end

  return pandoc.RawInline("latex", name .. "~\\ref{" .. identifier .. "}")
end
