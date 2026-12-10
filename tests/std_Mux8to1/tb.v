module tb;
  reg [2:0] sel;
  reg [7:0] data;
  wire y;
  integer i, errors;

  std_Mux8to1 dut (
    .S0(sel[0]), .S1(sel[1]), .S2(sel[2]),
    .D0(data[0]), .D1(data[1]), .D2(data[2]), .D3(data[3]),
    .D4(data[4]), .D5(data[5]), .D6(data[6]), .D7(data[7]),
    .Y(y)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 2048; i = i + 1) begin
      {sel, data} = i[10:0];
      #1;
      if (y !== data[sel]) begin
        errors = errors + 1;
        $display("FAIL: sel=%b data=%b expected=%b got=%b", sel, data, data[sel], y);
      end
    end
    if (errors == 0) $display("PASS: all 2048 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
