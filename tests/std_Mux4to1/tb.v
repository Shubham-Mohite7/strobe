module tb;
  reg [3:0] d;
  reg [1:0] s;
  wire y;
  integer i;
  integer errors;

  std_Mux4to1 dut (
    .D0(d[0]), .D1(d[1]), .D2(d[2]), .D3(d[3]),
    .S0(s[0]), .S1(s[1]),
    .Y(y)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 64; i = i + 1) begin
      {s, d} = i[5:0];
      #1;
      if (y !== d[s]) begin
        errors = errors + 1;
        $display("FAIL: d=%b s=%b expected=%b got=%b", d, s, d[s], y);
      end
    end

    if (errors == 0) $display("PASS: all 64 std_Mux4to1 cases");
    else $fatal(1, "%0d std_Mux4to1 failures", errors);
    $finish;
  end
endmodule
